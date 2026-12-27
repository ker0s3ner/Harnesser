//! Map tiles from OpenStreetMap, fetched as its tile policy asks (our own name, no referrer) and kept
//! for a week. Only the tiles a map in view needs are asked for.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::time::Duration;

const AGENT: &str = concat!("Harnesser/", env!("CARGO_PKG_VERSION"));
const KEEP: Duration = Duration::from_secs(7 * 24 * 3600);

fn valid(z: u32, x: u32, y: u32) -> bool { z <= 19 && x < 1 << z && y < 1 << z }

#[tauri::command]
pub async fn map_tile(z: u32, x: u32, y: u32) -> Result<String, String> {
    if !valid(z, x, y) { return Err("no such tile".into()); }
    let dir = crate::store::dir().join("tiles").join(z.to_string()).join(x.to_string());
    let path = dir.join(format!("{y}.png"));
    let age = path.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
    if age.is_none_or(|a| a > KEEP) {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let part = dir.join(format!("{y}.part"));
        let url = format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
        let got = crate::tools::run("curl", &["-fsSL", "--max-time", "10", "--max-filesize", "1000000", "-A", AGENT, "-o", &part.to_string_lossy(), &url], None, 12).await;
        // an old tile is better than a hole when there is no network
        match got {
            Ok(_) => std::fs::rename(&part, &path).map_err(|e| e.to_string())?,
            Err(e) if age.is_none() => return Err(e),
            Err(_) => {}
        }
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_real_tiles() {
        assert!(super::valid(0, 0, 0));
        assert!(super::valid(19, (1 << 19) - 1, 0));
        assert!(!super::valid(2, 4, 0));
        assert!(!super::valid(20, 0, 0));
        assert!(!super::valid(u32::MAX, 0, 0));
    }
}
