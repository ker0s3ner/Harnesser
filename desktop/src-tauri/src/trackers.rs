//! Issues and merge requests from GitLab (GitHub goes through `gh`).
//! A saved token is kept in the system keychain together with the address it belongs to, and is only
//! ever sent there.
use crate::tools::run;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;

#[derive(Serialize, Deserialize, Clone)]
struct Login { host: String, token: String }

#[derive(Serialize)]
pub struct Item { id: String, title: String, url: String, meta: String, group: String }

fn entry(kind: &str) -> Result<keyring::Entry, String> {
    if !["gitlab"].contains(&kind) { return Err("unknown tracker".into()); }
    keyring::Entry::new("dev.harnesser.desktop", kind).map_err(|e| e.to_string())
}
fn login(kind: &str) -> Option<Login> {
    serde_json::from_str(&entry(kind).ok()?.get_password().ok()?).ok()
}

#[tauri::command]
pub fn tracker_save(kind: String, host: String, token: String) -> Result<(), String> {
    let mut host = host.trim().trim_end_matches('/').to_string();
    if kind == "gitlab" && host.is_empty() { host = "https://gitlab.com".into(); }
    if !host.starts_with("https://") { host = format!("https://{host}"); }
    // these end up inside a curl config file
    if [&host, &token].iter().any(|s| s.contains(['"', '\\', '\n', '\r', ' '])) { return Err("spaces and quotes are not allowed".into()); }
    if token.is_empty() || host.len() < 12 { return Err("fill in every field".into()); }
    let text = serde_json::to_string(&Login { host, token }).map_err(|e| e.to_string())?;
    entry(&kind)?.set_password(&text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tracker_forget(kind: String) -> Result<(), String> {
    entry(&kind)?.delete_credential().map_err(|e| e.to_string())
}

/// Which services can be asked, and the address GitLab is connected to.
/// GitHub is missing (null) without `gh`, "" when signed out, otherwise the account name.
#[tauri::command]
pub async fn tracker_status() -> Value {
    let github = match which::which("gh") {
        Ok(_) => Some(run("gh", &["api", "user", "-q", ".login"], None, 12).await.map(|s| s.trim().to_string()).unwrap_or_default()),
        Err(_) => None,
    };
    json!({ "github": github, "gitlab": login("gitlab").map(|l| l.host) })
}

/// curl with its settings on stdin, so the token never shows up in the process list.
async fn call(url: &str, header: (&str, String)) -> Result<Value, String> {
    let config = format!("url = \"{url}\"\nheader = \"{}: {}\"\n", header.0, header.1);
    let mut c = tokio::process::Command::new("curl");
    c.args(["-sS", "--fail", "--max-time", "20", "-K", "-"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("no input")?.write_all(config.as_bytes()).await.map_err(|e| e.to_string())?;
    let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
    serde_json::from_slice(&out.stdout).map_err(|_| "the server's answer could not be read".into())
}

fn text(v: &Value) -> String { v.as_str().map(str::to_string).unwrap_or_else(|| if v.is_null() { String::new() } else { v.to_string() }) }
fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}
/// `group/project` of the folder's origin, if it lives on `host`.
async fn gitlab_project(cwd: &str, host: &str) -> Option<String> {
    let remote = run("git", &["-C", cwd, "remote", "get-url", "origin"], None, 10).await.ok()?;
    let want = host.trim_start_matches("https://").split('/').next()?;
    let rest = remote.trim().trim_start_matches("https://").trim_start_matches("ssh://");
    let rest = rest.split_once('@').map_or(rest, |x| x.1);
    let rest = rest.strip_prefix(want)?.trim_start_matches([':', '/']).trim_end_matches('/').trim_end_matches(".git");
    Some(rest.to_string())
}

async fn gitlab(list: &str, folders: Vec<String>) -> Result<Vec<Item>, String> {
    let l = login("gitlab").ok_or("GitLab is not connected")?;
    let what = if list == "pr" { "merge_requests" } else { "issues" };
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for folder in folders {
        let Some(project) = gitlab_project(&folder, &l.host).await else { continue };
        if seen.contains(&project) { continue; }
        let url = format!("{}/api/v4/projects/{}/{what}?state=opened&per_page=30", l.host, encode(&project));
        for i in call(&url, ("PRIVATE-TOKEN", l.token.clone())).await?.as_array().into_iter().flatten() {
            out.push(Item { id: format!("{}{}", if list == "pr" { "!" } else { "#" }, i["iid"]), title: text(&i["title"]),
                url: text(&i["web_url"]), meta: text(&i["author"]["name"]), group: project.clone() });
        }
        seen.push(project);
    }
    Ok(out)
}

#[tauri::command]
pub async fn tracker_items(kind: String, list: String, folders: Vec<String>) -> Result<Vec<Item>, String> {
    match kind.as_str() {
        "gitlab" => gitlab(&list, folders).await,
        _ => Err("unknown tracker".into()),
    }
}
