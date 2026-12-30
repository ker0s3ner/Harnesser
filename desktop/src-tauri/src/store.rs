//! Files under ~/.config/aiterm, shared with the terminal version.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::PathBuf};
use crate::procs::home;

pub fn dir() -> PathBuf {
    std::env::var_os("AITERM_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".config/aiterm"))
}

#[tauri::command]
pub fn store_read(name: String) -> Result<String, String> {
    if !["desktop.json", "workspace.json", "state.json", "tasks.json", "memory/facts.md", "background.txt"].contains(&name.as_str()) {
        return Err("not a store file".into());
    }
    Ok(fs::read_to_string(dir().join(name)).unwrap_or_default())
}

#[tauri::command]
pub fn store_write(name: String, text: String) -> Result<(), String> {
    if !["desktop.json", "workspace.json", "tasks.json", "memory/facts.md", "background.txt"].contains(&name.as_str()) { return Err("read only".into()); }
    let path = dir().join(&name);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp"); // write then rename, so a crash can't truncate the file
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

/// A copy of the chats from before patches moved out of them. Made once, never overwritten.
#[tauri::command]
pub fn store_backup() -> Result<(), String> {
    let (from, to) = (dir().join("desktop.json"), dir().join("desktop.json.bak"));
    if to.exists() { return Ok(()); }
    fs::copy(from, to).map(|_| ()).map_err(|e| e.to_string())
}

fn blob(name: &str) -> Result<PathBuf, String> {
    if name.len() != 32 || !name.chars().all(|c| c.is_ascii_hexdigit()) { return Err("not a blob".into()); }
    Ok(dir().join("diffs").join(name))
}

/// Text that never changes, kept under the hash of what it says.
#[tauri::command(async)]
pub fn blob_put(text: String) -> Result<String, String> {
    let name: String = Sha256::digest(text.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let path = blob(&name)?;
    if !path.exists() {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        fs::rename(tmp, path).map_err(|e| e.to_string())?;
    }
    Ok(name)
}

#[tauri::command(async)]
pub fn blob_get(name: String) -> Result<String, String> {
    fs::read_to_string(blob(&name)?).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Entry { name: String, dir: bool, size: u64 }

/// The Files panel: list a folder, and read a text file (first 400 kB).
#[tauri::command]
pub fn fs_list(path: String) -> Result<Vec<Entry>, String> {
    let mut out: Vec<Entry> = fs::read_dir(path).map_err(|e| e.to_string())?.flatten().take(2000).map(|e| {
        let meta = e.metadata().ok();
        Entry { name: e.file_name().to_string_lossy().into_owned(), dir: e.path().is_dir(), size: meta.map_or(0, |m| m.len()) }
    }).collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command]
pub fn fs_read(path: String) -> Result<String, String> {
    use std::io::Read;
    let f = fs::File::open(&path).map_err(|e| e.to_string())?;
    if !f.metadata().map_err(|e| e.to_string())?.is_file() { return Err("not a file".into()); }
    let mut buf = Vec::new();
    f.take(400_000).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.iter().take(8000).any(|b| *b == 0) { return Err("binary file".into()); }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn append(path: PathBuf, text: &str) -> Result<(), String> {
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let mut f = fs::OpenOptions::new().create(true).append(true).open(path).map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn memory_append(text: String) -> Result<(), String> {
    append(dir().join("memory/facts.md"), &text)
}

#[tauri::command]
pub fn chat_log(id: String, text: String) -> Result<(), String> {
    if !id.chars().all(|c| c.is_ascii_alphanumeric()) { return Err("bad chat id".into()); }
    append(dir().join(format!("memory/chats/{id}.md")), &text)
}

#[derive(Serialize)]
pub struct Found { source: &'static str, path: String, text: String }

/// Instruction and memory files other assistants keep on this computer. Read by the manual import and by memory sync (memory.ts).
#[tauri::command]
pub fn import_scan() -> Vec<Found> {
    let h = home();
    let mut files: Vec<(&'static str, PathBuf)> = vec![
        ("Claude Code", h.join(".claude/CLAUDE.md")), ("Codex", h.join(".codex/AGENTS.md")),
        ("Gemini", h.join(".gemini/GEMINI.md")), ("Qwen", h.join(".qwen/QWEN.md")),
    ];
    let mut each = |source, folder: PathBuf| {
        for e in fs::read_dir(folder).into_iter().flatten().flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x == "md") && p.file_name().is_some_and(|n| n != "MEMORY.md") {
                files.push((source, p));
            }
        }
    };
    each("Codex", h.join(".codex/memories"));
    for e in fs::read_dir(h.join(".claude/projects")).into_iter().flatten().flatten() {
        each("Claude Code", e.path().join("memory"));
    }
    files.into_iter().filter_map(|(source, p)| {
        let mut text = fs::read_to_string(&p).ok()?;
        if text.trim().is_empty() { return None; }
        if text.len() > 6000 { let mut n = 6000; while !text.is_char_boundary(n) { n -= 1; } text.truncate(n); }
        Some(Found { source, path: p.display().to_string(), text })
    }).collect()
}

#[tauri::command]
pub fn save_image(data: String, ext: String) -> Result<String, String> {
    if !["png", "jpg", "jpeg", "gif", "webp"].contains(&ext.as_str()) { return Err("not an image".into()); }
    let bytes = B64.decode(data).map_err(|e| e.to_string())?;
    let folder = dir().join("paste");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let path = folder.join(format!("paste-{stamp}.{ext}"));
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

/// Codex writes its rate limits into its session logs: the newest reading, if there is one.
#[tauri::command(async)]
pub fn codex_limits() -> Option<serde_json::Value> {
    use std::io::{Read, Seek, SeekFrom};
    fn newest(dir: PathBuf, depth: u8, out: &mut Vec<(std::time::SystemTime, PathBuf)>) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() { if depth < 3 { newest(p, depth + 1, out) } }
            else if p.extension().is_some_and(|x| x == "jsonl") {
                if let Ok(t) = e.metadata().and_then(|m| m.modified()) { out.push((t, p)) }
            }
        }
    }
    fn find(v: &serde_json::Value) -> Option<serde_json::Value> {
        let map = v.as_object()?;
        match map.get("rate_limits") {
            Some(r) if r.is_object() => Some(r.clone()),
            _ => map.values().find_map(find),
        }
    }
    let mut files = Vec::new();
    newest(home().join(".codex/sessions"), 0, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in files.into_iter().take(3) {
        let mut f = fs::File::open(path).ok()?;
        let size = f.metadata().ok()?.len();
        f.seek(SeekFrom::Start(size.saturating_sub(1_500_000))).ok()?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).ok()?;
        let text = String::from_utf8_lossy(&buf);
        if let Some(found) = text.lines().rev().filter(|l| l.contains("\"rate_limits\""))
            .find_map(|l| serde_json::from_str::<serde_json::Value>(l).ok().as_ref().and_then(find)) {
            return Some(found);
        }
    }
    None
}
