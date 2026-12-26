//! File tools for the built-in agent that drives local models. Every path is held inside the chat's folder.
use std::{fs, path::{Component, Path, PathBuf}};

const SKIP: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".next", ".venv", "__pycache__"];

/// `path` (relative, or absolute inside `root`) as a real location under `root`, following no link out of it.
fn inside(root: &str, path: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(root).map_err(|_| "the chat's folder does not exist".to_string())?;
    let given = Path::new(path);
    let rel = if given.is_absolute() {
        given.strip_prefix(&root).map_err(|_| format!("{path} is outside the folder"))?.to_path_buf()
    } else {
        given.to_path_buf()
    };
    let mut full = root.clone();
    for part in rel.components() {
        match part {
            Component::Normal(p) => full.push(p),
            Component::CurDir => {}
            _ => return Err("paths may not use ..".into()),
        }
        if full.symlink_metadata().is_ok() {
            full = fs::canonicalize(&full).map_err(|_| format!("{path} is a broken link"))?;
            if !full.starts_with(&root) { return Err(format!("{path} leads outside the folder")); }
        }
    }
    Ok(full)
}

#[tauri::command]
pub fn agent_read(root: String, path: String) -> Result<String, String> {
    let full = inside(&root, &path)?;
    let meta = fs::metadata(&full).map_err(|_| format!("{path} does not exist"))?;
    if !meta.is_file() { return Err(format!("{path} is not a file")); }
    if meta.len() > 1_000_000 { return Err(format!("{path} is too large to read")); }
    fs::read_to_string(full).map_err(|_| format!("{path} is not a text file"))
}

/// A picture or other file from the folder, as base64, for the editor to show.
#[tauri::command]
pub fn agent_bytes(root: String, path: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let full = inside(&root, &path)?;
    let meta = fs::metadata(&full).map_err(|_| format!("{path} does not exist"))?;
    if !meta.is_file() { return Err(format!("{path} is not a file")); }
    if meta.len() > 50_000_000 { return Err(format!("{path} is too large to show")); }
    fs::read(full).map(|b| STANDARD.encode(b)).map_err(|e| e.to_string())
}

/// Kinds of file that are safe to hand to their own app: none of them runs when opened.
const DOCUMENTS: &[&str] = &["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "csv", "tsv",
    "pages", "numbers", "key", "epub", "txt", "md", "png", "jpg", "jpeg", "gif", "webp", "heic", "tif", "tiff", "mp3", "wav", "m4a", "mp4", "mov"];

/// Opens a document in the app the system uses for it, or with `reveal` shows any file in its folder.
#[tauri::command]
pub fn agent_open(root: String, path: String, reveal: bool) -> Result<(), String> {
    let full = inside(&root, &path)?;
    let ext = full.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !reveal && !DOCUMENTS.contains(&ext.as_str()) { return Err("only documents and media are opened from here".into()); }
    let mut command = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("/usr/bin/open");
        if reveal { c.arg("-R"); }
        c.arg(&full);
        c
    } else {
        let mut c = std::process::Command::new(if cfg!(windows) { "explorer" } else { "xdg-open" });
        c.arg(if reveal { full.parent().unwrap_or(&full) } else { &full });
        c
    };
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// What macOS Quick Look would show for a file, as a PNG: for formats the app can't draw itself.
#[tauri::command]
pub async fn agent_thumbnail(root: String, path: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let full = inside(&root, &path)?;
    if !cfg!(target_os = "macos") || !full.is_file() { return Err("no preview".into()); }
    let out = std::env::temp_dir().join(format!("harnesser-look-{}-{:?}", std::process::id(), std::thread::current().id()));
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let made = tokio::time::timeout(std::time::Duration::from_secs(20),
        tokio::process::Command::new("/usr/bin/qlmanage").args(["-t", "-s", "1600", "-o"]).arg(&out).arg(&full).kill_on_drop(true).output()).await;
    let png = full.file_name().map(|n| out.join(format!("{}.png", n.to_string_lossy())));
    let bytes = png.and_then(|p| fs::read(p).ok());
    let _ = fs::remove_dir_all(&out);
    made.map_err(|_| "Quick Look took too long".to_string())?.map_err(|e| e.to_string())?;
    bytes.map(|b| STANDARD.encode(b)).ok_or_else(|| "no preview".into())
}

/// A copy of one of the folder's files in Downloads, never over one already there.
#[tauri::command]
pub fn agent_export(app: tauri::AppHandle, root: String, path: String) -> Result<String, String> {
    use tauri::Manager;
    let from = inside(&root, &path)?;
    if !from.is_file() { return Err(format!("{path} is not a file")); }
    copy_new(&from, &app.path().download_dir().map_err(|e| e.to_string())?)
}

fn copy_new(from: &Path, dir: &Path) -> Result<String, String> {
    let name = from.file_name().ok_or("no file name")?.to_string_lossy().into_owned();
    let (stem, ext) = match name.rfind('.') { Some(i) if i > 0 => name.split_at(i), _ => (name.as_str(), "") };
    let mut source = fs::File::open(from).map_err(|e| e.to_string())?;
    for n in 1..1000 {
        let to = dir.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") });
        match fs::OpenOptions::new().write(true).create_new(true).open(&to) {
            Ok(mut out) => return std::io::copy(&mut source, &mut out).map(|_| to.display().to_string()).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("too many copies of that file".into())
}

#[tauri::command]
pub fn agent_write(root: String, path: String, content: String) -> Result<(), String> {
    let full = inside(&root, &path)?;
    let base = fs::canonicalize(&root).map_err(|e| e.to_string())?;
    // a hook written into .git would run on the next commit
    if full.strip_prefix(&base).map_err(|e| e.to_string())?.components().any(|c| c.as_os_str().eq_ignore_ascii_case(".git")) {
        return Err("the .git folder is off limits".into());
    }
    if let Some(dir) = full.parent() { fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    fs::write(full, content).map_err(|e| e.to_string())
}

/// Files below `dir`, relative to the folder, leaving out dependencies and build output.
fn walk(base: &Path, dir: &Path, depth: u8, limit: usize, out: &mut Vec<String>) {
    let mut entries: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= limit { return; }
        let Ok(kind) = e.file_type() else { continue };
        let path = e.path();
        let name = path.strip_prefix(base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        if kind.is_dir() {
            if SKIP.iter().any(|s| e.file_name() == *s) { continue; }
            if depth == 0 { out.push(name + "/"); } else { walk(base, &path, depth - 1, limit, out); }
        } else if kind.is_file() {
            out.push(name);
        }
    }
}

#[tauri::command]
pub fn agent_list(root: String, path: String) -> Result<Vec<String>, String> {
    let dir = inside(&root, &path)?;
    if !dir.is_dir() { return Err(format!("{path} is not a folder")); }
    let mut out = Vec::new();
    walk(&fs::canonicalize(&root).map_err(|e| e.to_string())?, &dir, 3, 300, &mut out);
    Ok(out)
}

/// Lines containing `text`, ignoring case, as `file:line: content`.
#[tauri::command]
pub async fn agent_search(root: String, text: String) -> Result<Vec<String>, String> {
    let base = inside(&root, "")?;
    let needle = text.to_lowercase();
    if needle.is_empty() { return Err("nothing to search for".into()); }
    let mut files = Vec::new();
    walk(&base, &base, 12, 4000, &mut files);
    let mut out = Vec::new();
    for file in files {
        let full = base.join(&file);
        if fs::metadata(&full).map_or(true, |m| m.len() > 500_000) { continue; }
        let Ok(body) = fs::read_to_string(full) else { continue };
        for (n, line) in body.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                out.push(format!("{file}:{}: {}", n + 1, line.trim().chars().take(200).collect::<String>()));
                if out.len() >= 60 { return Ok(out); }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_the_folder() {
        let tmp = std::env::temp_dir().join(format!("harnesser-agent-{}", std::process::id()));
        let root = tmp.join("root");
        fs::create_dir_all(&root).unwrap();
        fs::write(tmp.join("secret"), "s").unwrap();
        let r = root.to_str().unwrap().to_string();
        assert!(agent_write(r.clone(), "a/b.txt".into(), "hi".into()).is_ok());
        assert_eq!(agent_read(r.clone(), "a/b.txt".into()).unwrap(), "hi");
        assert!(agent_read(r.clone(), "../secret".into()).is_err());
        assert!(agent_read(r.clone(), tmp.join("secret").to_str().unwrap().into()).is_err());
        assert!(agent_write(r.clone(), ".git/hooks/pre-commit".into(), "x".into()).is_err());
        assert!(agent_write(r.clone(), ".GIT/config".into(), "x".into()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&tmp, root.join("out")).unwrap();
            std::os::unix::fs::symlink(tmp.join("nothing"), root.join("dangling")).unwrap();
            assert!(agent_read(r.clone(), "out/secret".into()).is_err());
            assert!(agent_write(r.clone(), "out/new".into(), "x".into()).is_err());
            assert!(agent_write(r.clone(), "dangling".into(), "x".into()).is_err());
        }
        fs::remove_dir_all(tmp).unwrap();
    }
}

#[cfg(test)]
mod export_tests {
    #[test]
    fn copies_never_replace() {
        let dir = std::env::temp_dir().join(format!("hx-export-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let from = dir.join("a.txt");
        std::fs::write(&from, "hi").unwrap();
        let to = super::copy_new(&from, &dir).unwrap();
        assert!(to.ends_with("a (2).txt"), "{to}");
        assert_eq!(std::fs::read_to_string(to).unwrap(), "hi");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
