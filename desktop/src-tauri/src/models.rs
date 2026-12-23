//! Looking up downloadable models on Hugging Face. Ollama does the downloading itself (`hf.co/…`).
use crate::tools::run;
use serde_json::Value;

async fn get(url: &str) -> Result<Value, String> {
    let out = run("curl", &["-fsSL", "--max-time", "20", url], None, 25).await?;
    serde_json::from_str(&out).map_err(|_| "Hugging Face's answer could not be read".into())
}

fn repo_ok(s: &str) -> bool {
    s.split('/').count() == 2 && s.len() < 200 && !s.contains("..") && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
}

/// Repositories with files Ollama can run, most downloaded first.
#[tauri::command]
pub async fn hf_search(query: String) -> Result<Value, String> {
    let q: String = query.chars().take(80).map(|c| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c.to_string() } else { "%20".into() }).collect();
    get(&format!("https://huggingface.co/api/models?search={q}&filter=gguf&sort=downloads&limit=20")).await
}

#[tauri::command]
pub async fn hf_files(repo: String) -> Result<Value, String> {
    if !repo_ok(&repo) { return Err("not a repository name".into()); }
    get(&format!("https://huggingface.co/api/models/{repo}/tree/main")).await
}
