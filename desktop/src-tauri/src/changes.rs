//! What a reply changed: the folder is noted before and after, without touching the repository's own index.
use std::{path::{Path, PathBuf}, process::Stdio, time::Duration};
use tokio::process::Command;

async fn git(dir: &Path, index: Option<&Path>, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut c = Command::new("git");
    // nothing the repository's config says may run just because we are looking
    c.arg("-C").arg(dir).args(["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "core.hooksPath=/dev/null"])
        .args(args).stdin(Stdio::null()).kill_on_drop(true);
    if let Some(index) = index { c.env("GIT_INDEX_FILE", index); }
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    let out = tokio::time::timeout(Duration::from_secs(20), c.output()).await
        .map_err(|_| "git took too long".to_string())?.map_err(|e| e.to_string())?;
    if out.status.success() { Ok(out.stdout) } else { Err(String::from_utf8_lossy(&out.stderr).into_owned()) }
}

async fn line(dir: &Path, args: &[&str]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&git(dir, None, args).await?).trim().to_string())
}

#[derive(serde::Serialize)]
pub struct Snapshot { top: String, tree: String }

/// The whole working folder, new files included and ignored ones left out, as a git tree.
#[tauri::command]
pub async fn git_snapshot(cwd: String) -> Result<Snapshot, String> {
    let top = PathBuf::from(line(Path::new(&cwd), &["rev-parse", "--show-toplevel"]).await?);
    if top == crate::procs::home() {
        return Err("the home folder is too large to watch".into());
    }
    let real = PathBuf::from(line(&top, &["rev-parse", "--path-format=absolute", "--git-path", "index"]).await?);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let index = std::env::temp_dir().join(format!("harnesser-{}-{stamp}.index", std::process::id()));
    // starting from the real index means unchanged files are not read again
    let _ = std::fs::copy(real, &index);
    let tree = async {
        git(&top, Some(&index), &["add", "-A"]).await?;
        git(&top, Some(&index), &["write-tree"]).await
    }
    .await;
    let _ = std::fs::remove_file(&index);
    Ok(Snapshot { tree: String::from_utf8_lossy(&tree?).trim().to_string(), top: top.display().to_string() })
}

#[tauri::command]
pub async fn git_changes(top: String, from: String, to: String) -> Result<String, String> {
    let hex = |s: &str| s.len() >= 40 && s.bytes().all(|b| b.is_ascii_hexdigit());
    if !hex(&from) || !hex(&to) { return Err("not a snapshot".into()); }
    let patch = git(Path::new(&top), None, &["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", &from, &to]).await?;
    Ok(String::from_utf8_lossy(&patch[..patch.len().min(2_000_000)]).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sees_edits_and_new_files() {
        tauri::async_runtime::block_on(async {
            let dir = std::env::temp_dir().join(format!("harnesser-changes-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            git(&dir, None, &["init", "-q"]).await.unwrap();
            std::fs::write(dir.join("a.txt"), "one\n").unwrap();
            let cwd = dir.display().to_string();
            let before = git_snapshot(cwd.clone()).await.unwrap();
            std::fs::write(dir.join("a.txt"), "two\n").unwrap();
            std::fs::write(dir.join("b.txt"), "new\n").unwrap();
            let after = git_snapshot(cwd).await.unwrap();
            let patch = git_changes(after.top, before.tree, after.tree).await.unwrap();
            assert!(patch.contains("-one") && patch.contains("+two") && patch.contains("b.txt"), "{patch}");
            // the user's own index was never written
            assert_eq!(line(&dir, &["status", "--porcelain"]).await.unwrap(), "?? a.txt\n?? b.txt");
            std::fs::remove_dir_all(&dir).unwrap();
        });
    }
}
