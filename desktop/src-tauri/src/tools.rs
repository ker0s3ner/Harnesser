//! Folder picking, GitHub lists and updating the assistant CLIs. The interface only names what it
//! wants; every command line here is fixed.
use serde::Serialize;
use std::{path::{Path, PathBuf}, process::Stdio, time::Duration};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog().file().blocking_pick_folder().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}

pub async fn run(program: &str, args: &[&str], cwd: Option<&Path>, seconds: u64) -> Result<String, String> {
    let path = which::which(program).map_err(|_| format!("{program} is not installed"))?;
    let mut c = tokio::process::Command::new(path);
    c.args(args).stdin(Stdio::null()).kill_on_drop(true);
    if let Some(dir) = cwd { c.current_dir(dir); }
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    let out = tokio::time::timeout(Duration::from_secs(seconds), c.output())
        .await.map_err(|_| "timed out".to_string())?.map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() { Ok(text) } else { Err(format!("{}{text}", String::from_utf8_lossy(&out.stderr)).trim().to_string()) }
}

#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Open pull requests or issues of the repository in `cwd`, as the JSON `gh` prints.
#[tauri::command]
pub async fn gh_list(kind: String, cwd: String) -> Result<String, String> {
    if kind != "pr" && kind != "issue" { return Err("unknown list".into()); }
    let dir = PathBuf::from(cwd);
    if !dir.is_dir() { return Err("folder not found".into()); }
    run("gh", &[&kind, "list", "--limit", "30", "--json", "number,title,url,author,updatedAt"], Some(&dir), 25).await
}

/// Open pull requests or issues anywhere on GitHub that are in your repositories or involve you.
#[tauri::command]
pub async fn gh_mine(kind: String) -> Result<Vec<serde_json::Value>, String> {
    let what = match kind.as_str() { "pr" => "prs", "issue" => "issues", _ => return Err("unknown list".into()) };
    let mut found = Vec::new();
    for who in ["--owner=@me", "--involves=@me"] {
        let out = run("gh", &["search", what, who, "--state=open", "--limit", "50", "--json", "number,title,url,author,updatedAt,repository"], None, 25).await?;
        found.extend(serde_json::from_str::<Vec<serde_json::Value>>(&out).map_err(|e| e.to_string())?);
    }
    Ok(found)
}

/// How a tool was installed decides how it is updated.
struct Tool { key: &'static str, bin: &'static str, package: &'static str }
const TOOLS: &[Tool] = &[
    Tool { key: "claude", bin: "claude", package: "@anthropic-ai/claude-code" },
    Tool { key: "codex", bin: "codex", package: "@openai/codex" },
    Tool { key: "gemini", bin: "gemini", package: "@google/gemini-cli" },
    Tool { key: "opencode", bin: "opencode", package: "opencode-ai" },
];

enum Via { Brew, Npm, Own }

fn via(bin: &str) -> Option<Via> {
    let real = std::fs::canonicalize(which::which(bin).ok()?).ok()?;
    let real = real.to_string_lossy().replace('\\', "/");
    if real.contains("/Cellar/") || real.contains("/Caskroom/") { return Some(Via::Brew); }
    if real.contains("/node_modules/") || real.ends_with(".cmd") { return Some(Via::Npm); }
    // claude and codex ship their own updater; others we would only be guessing at
    matches!(bin, "claude" | "codex" | "opencode").then_some(Via::Own)
}

fn version(text: &str) -> Option<(u64, u64, u64)> {
    text.split(|c: char| !(c.is_ascii_digit() || c == '.')).find_map(|word| {
        let mut n = word.split('.').map(|p| p.parse::<u64>().ok());
        Some((n.next()??, n.next()??, n.next()??))
    })
}

fn shown(v: (u64, u64, u64)) -> String { format!("{}.{}.{}", v.0, v.1, v.2) }

#[derive(Serialize)]
pub struct Outdated { key: &'static str, current: String, latest: String }

async fn check(tool: &'static Tool) -> Option<Outdated> {
    let how = via(tool.bin)?;
    let current = version(&run(tool.bin, &["--version"], None, 20).await.ok()?)?;
    let latest = match how {
        // Homebrew can lag behind npm: offer only what brew itself can install
        Via::Brew => {
            let json = run("brew", &["info", "--json=v2", tool.bin], None, 40).await.ok()?;
            let v: serde_json::Value = serde_json::from_str(&json).ok()?;
            let stable = v["formulae"][0]["versions"]["stable"].as_str().or(v["casks"][0]["version"].as_str())?;
            version(stable)?
        }
        _ => {
            let url = format!("https://registry.npmjs.org/{}/latest", tool.package);
            let json = run("curl", &["-fsSL", "--max-time", "15", &url], None, 20).await.ok()?;
            version(serde_json::from_str::<serde_json::Value>(&json).ok()?["version"].as_str()?)?
        }
    };
    (latest > current).then(|| Outdated { key: tool.key, current: shown(current), latest: shown(latest) })
}

#[tauri::command]
pub async fn provider_updates() -> Vec<Outdated> {
    let tasks: Vec<_> = TOOLS.iter().map(|t| tauri::async_runtime::spawn(check(t))).collect();
    let mut found = Vec::new();
    for task in tasks {
        if let Ok(Some(o)) = task.await { found.push(o); }
    }
    found
}

#[tauri::command]
pub async fn provider_update(key: String) -> Result<(), String> {
    let tool = TOOLS.iter().find(|t| t.key == key).ok_or("unknown tool")?;
    let latest = format!("{}@latest", tool.package);
    let done = match via(tool.bin).ok_or("don't know how this one was installed")? {
        Via::Brew => run("brew", &["upgrade", tool.bin], None, 600).await,
        Via::Npm => run("npm", &["install", "-g", &latest], None, 600).await,
        Via::Own => run(tool.bin, &[if tool.bin == "opencode" { "upgrade" } else { "update" }], None, 600).await,
    };
    // say what the tool said, and don't call it done unless the version really moved
    let said = done.map_err(|e| tail(&e))?;
    match check(tool).await {
        Some(still) => Err(format!("Still on {} after updating.\n{}", still.current, tail(&said))),
        None => Ok(()),
    }
}

fn tail(text: &str) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(8)..].join("\n")
}
