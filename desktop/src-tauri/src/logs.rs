//! The session logs other command-line tools keep, for bringing their chats over. Only these folders are read.
use serde::Serialize;
use std::{fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, time::SystemTime};
use crate::procs::home;

const NEWEST: usize = 300;

#[derive(Serialize)]
pub struct Log { source: &'static str, path: String }

fn roots() -> [(&'static str, PathBuf); 2] {
    [("Claude Code", home().join(".claude/projects")), ("Codex", home().join(".codex/sessions"))]
}

fn walk(dir: &Path, depth: u8, source: &'static str, out: &mut Vec<(SystemTime, Log)>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            // Claude Code keeps its helper agents' logs one level further down
            if depth > 0 { walk(&p, depth - 1, source, out) }
        } else if kind.is_file() && p.extension().is_some_and(|x| x == "jsonl") {
            if let Ok(t) = e.metadata().and_then(|m| m.modified()) { out.push((t, Log { source, path: p.display().to_string() })) }
        }
    }
}

#[tauri::command(async)]
pub fn log_list() -> Vec<Log> {
    let mut out = Vec::new();
    for (source, root) in roots() {
        walk(&root, if source == "Codex" { 3 } else { 1 }, source, &mut out);
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().take(NEWEST).map(|(_, log)| log).collect()
}

/// The lines of a log that can hold conversation. Logs run to hundreds of megabytes of everything else.
#[tauri::command(async)]
pub fn log_read(path: String) -> Result<String, String> {
    const KEEP: [&str; 5] = ["\"type\":\"user\"", "\"type\":\"assistant\"", "\"type\":\"message\"", "\"type\":\"session_meta\"", "\"type\":\"custom-title\""];
    let full = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if !roots().iter().any(|(_, root)| fs::canonicalize(root).is_ok_and(|r| full.starts_with(r))) {
        return Err("not a session log".into());
    }
    let mut out = String::new();
    for line in BufReader::new(fs::File::open(full).map_err(|e| e.to_string())?).split(b'\n') {
        let Ok(line) = line else { break };
        // pictures and huge tool results are of no use here
        if line.len() > 300_000 { continue; }
        let line = String::from_utf8_lossy(&line);
        if KEEP.iter().any(|k| line.contains(k)) && !line.contains("\"tool_result\"") {
            out.push_str(&line);
            out.push('\n');
            if out.len() > 4_000_000 { break; }
        }
    }
    Ok(out)
}
