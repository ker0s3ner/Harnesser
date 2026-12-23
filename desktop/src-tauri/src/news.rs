//! Letters from the project: one public file on its website, read without sending anything about you.
use std::time::Duration;

const URL: &str = "https://ker0s3ner.github.io/Harnesser/news.json";

#[tauri::command]
pub async fn news() -> Result<String, String> {
    let path = crate::store::dir().join("news.json");
    let age = path.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
    if age.is_none_or(|a| a > Duration::from_secs(3 * 3600)) {
        if let Ok(text) = crate::tools::run("curl", &["-fsSL", "--max-time", "10", "--max-filesize", "100000", URL], None, 12).await {
            if serde_json::from_str::<serde_json::Value>(&text).is_ok() {
                let _ = std::fs::create_dir_all(crate::store::dir());
                let _ = std::fs::write(&path, &text);
            }
        }
    }
    std::fs::read_to_string(path).map_err(|_| "no news".into())
}
