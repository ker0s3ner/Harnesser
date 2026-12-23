//! Dictation, on this computer: Whisper large-v3-turbo through whisper.cpp. Nothing is sent anywhere.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use sha2::{Digest, Sha256};
use std::{io::Read, path::PathBuf, sync::{Arc, Mutex}};
use tauri::{AppHandle, Emitter, State};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

const FILE: &str = "ggml-large-v3-turbo-q5_0.bin";
const SIZE: u64 = 574_041_195;
const SHA256: &str = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2";

#[derive(Default)]
pub struct Speech(Arc<Mutex<Option<(PathBuf, WhisperContext)>>>);

fn own() -> PathBuf { crate::store::dir().join("speech").join(FILE) }

/// Our own download, or a turbo model another tool already keeps in the usual place.
fn model() -> Option<PathBuf> {
    let shared = crate::procs::home().join(".cache/whisper");
    [own(), shared.join("ggml-large-v3-turbo.bin"), shared.join(FILE)].into_iter().find(|p| p.is_file())
}

#[tauri::command]
pub fn voice_ready() -> bool { model().is_some() }

fn digest(path: &PathBuf) -> std::io::Result<String> {
    let (mut file, mut hash, mut buf) = (std::fs::File::open(path)?, Sha256::new(), vec![0u8; 1 << 20]);
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 { break; }
        hash.update(&buf[..n]);
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Fetches the model, telling the window how far along it is. Kept only if it is exactly the known file.
#[tauri::command]
pub async fn voice_download(app: AppHandle) -> Result<(), String> {
    let to = own();
    let part = to.with_extension("part");
    std::fs::create_dir_all(to.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    let url = format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{FILE}");
    let mut c = tokio::process::Command::new("curl");
    c.args(["-fsSL", "-C", "-", "--retry", "3", "-o"]).arg(&part).arg(url).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let status = loop {
        match tokio::time::timeout(std::time::Duration::from_millis(500), child.wait()).await {
            Ok(done) => break done.map_err(|e| e.to_string())?,
            Err(_) => {
                let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                let _ = app.emit("voice-download", have as f64 / SIZE as f64);
            }
        }
    };
    if !status.success() { return Err("the download stopped; try again to continue it".into()); }
    let checked = part.clone();
    let got = tauri::async_runtime::spawn_blocking(move || digest(&checked)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    if got != SHA256 {
        let _ = std::fs::remove_file(&part);
        return Err("the downloaded file is damaged; try again".into());
    }
    std::fs::rename(part, to).map_err(|e| e.to_string())
}

/// `audio` is 16 kHz mono samples (little-endian f32). `words` are names it should know how to spell.
#[tauri::command]
pub async fn voice_transcribe(speech: State<'_, Speech>, audio: String, language: String, words: String) -> Result<String, String> {
    let raw = B64.decode(audio).map_err(|e| e.to_string())?;
    let samples: Vec<f32> = raw.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let path = model().ok_or("the speech model is not downloaded yet")?;
    let held = speech.0.clone();
    tauri::async_runtime::spawn_blocking(move || transcribe(&held, path, samples, &language, &words)).await.map_err(|e| e.to_string())?
}

fn transcribe(held: &Mutex<Option<(PathBuf, WhisperContext)>>, path: PathBuf, mut samples: Vec<f32>, language: &str, words: &str) -> Result<String, String> {
    if samples.len() < 4_000 { return Ok(String::new()); } // under a quarter of a second
    // silence makes Whisper invent sentences
    if samples.iter().all(|s| s.abs() < 0.01) { return Ok(String::new()); }
    samples.resize(samples.len().max(17_600), 0.0); // it wants at least a second
    let mut held = held.lock().map_err(|_| "busy")?;
    if held.as_ref().is_none_or(|(p, _)| *p != path) {
        let ctx = WhisperContext::new_with_params(&path, WhisperContextParameters::default()).map_err(|e| e.to_string())?;
        *held = Some((path, ctx));
    }
    let mut state = held.as_ref().ok_or("no model")?.1.create_state().map_err(|e| e.to_string())?;
    let mut p = FullParams::new(SamplingStrategy::BeamSearch { beam_size: 5, patience: -1.0 });
    p.set_language(Some(if language.is_empty() { "auto" } else { language }));
    let words = words.replace('\0', " ");
    if !words.trim().is_empty() { p.set_initial_prompt(&words); }
    p.set_suppress_blank(true);
    p.set_n_threads(std::thread::available_parallelism().map_or(4, |n| n.get().min(8)) as i32);
    p.set_print_progress(false);
    p.set_print_realtime(false);
    p.set_print_timestamps(false);
    p.set_print_special(false);
    state.full(p, &samples).map_err(|e| e.to_string())?;
    let text: String = state.as_iter().filter_map(|s| s.to_str_lossy().ok().map(|t| t.into_owned())).collect();
    Ok(text.trim().to_string())
}

#[cfg(test)]
mod tests {
    /// `SPEECH_WAV=sample.f32 cargo test --release spoken -- --ignored --nocapture`, with a local model.
    #[test]
    #[ignore]
    fn spoken() {
        let raw = std::fs::read(std::env::var("SPEECH_WAV").expect("SPEECH_WAV")).unwrap();
        let samples = raw.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let held = std::sync::Mutex::new(None);
        let started = std::time::Instant::now();
        println!("{:?}", super::transcribe(&held, super::model().expect("a model"), samples, "", "Harnesser"));
        println!("took {:?}", started.elapsed());
    }
}
