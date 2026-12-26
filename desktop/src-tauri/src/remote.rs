//! Harnesser Web: the phone or browser view. A small server that hands out one page and passes its requests to the
//! window, which answers them. It is off until turned on, every request needs the secret token, and nothing here
//! can run a command or touch a file by itself: it can only do what the window offers to do.
use std::{collections::HashMap, fs, io::Read, net::{IpAddr, UdpSocket}, sync::{atomic::{AtomicU64, Ordering}, mpsc, Arc, Mutex}, thread, time::Duration};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tiny_http::{Header, Method, Request, Response, Server};

/// Fixed, so a link saved on a phone keeps working.
const PORT: u16 = 4280;
const LIMIT: u64 = 64 * 1024;

#[derive(Default)]
pub struct Remote {
    server: Mutex<Option<(Arc<Server>, thread::JoinHandle<()>, String)>>,
    waiting: Mutex<HashMap<u64, mpsc::Sender<String>>>,
    next: AtomicU64,
}

#[derive(Serialize, Clone)]
struct Call { rid: u64, body: serde_json::Value }

#[derive(Serialize)]
pub struct Info { on: bool, url: String, link: String }

fn token_file() -> std::path::PathBuf { crate::store::dir().join("remote-token") }

/// The secret in the pairing link: 256 random bits, readable only by you.
fn token(fresh: bool) -> Result<String, String> {
    let path = token_file();
    if !fresh {
        if let Ok(t) = fs::read_to_string(&path) {
            let t = t.trim();
            if t.len() == 64 { return Ok(t.into()); }
        }
    }
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&path);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    std::io::Write::write_all(&mut options.open(&path).map_err(|e| e.to_string())?, t.as_bytes()).map_err(|e| e.to_string())?;
    Ok(t)
}

/// Where to listen, and the address to give the other device.
fn addresses(reach: &str) -> Result<(String, String), String> {
    match reach {
        "local" => Ok(("127.0.0.1".into(), "127.0.0.1".into())),
        "tailscale" => {
            let cli = which::which("tailscale").ok().or_else(|| Some("/Applications/Tailscale.app/Contents/MacOS/Tailscale".into()).filter(|p: &std::path::PathBuf| p.is_file()))
                .ok_or("Tailscale isn't installed")?;
            let out = std::process::Command::new(cli).args(["ip", "-4"]).output().map_err(|e| e.to_string())?;
            let ip = String::from_utf8_lossy(&out.stdout).lines().next().and_then(|l| l.trim().parse::<IpAddr>().ok())
                .ok_or("Tailscale isn't connected")?;
            Ok((ip.to_string(), ip.to_string()))
        }
        "lan" => {
            // which of this computer's addresses faces the network; nothing is sent
            let probe = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
            probe.connect("192.0.2.1:9").map_err(|_| "this computer isn't on a network")?;
            Ok(("0.0.0.0".into(), probe.local_addr().map_err(|e| e.to_string())?.ip().to_string()))
        }
        _ => Err("unknown setting".into()),
    }
}

/// Compared in the same time whether the first letter is wrong or the last.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

fn header(name: &str, value: &str) -> Header { Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("plain header") }

fn reply(request: Request, status: u16, kind: &str, body: Vec<u8>) {
    let mut r = Response::from_data(body).with_status_code(status);
    for (n, v) in [("Content-Type", kind), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"),
        ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://upload.wikimedia.org; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")] {
        r.add_header(header(n, v));
    }
    let _ = request.respond(r);
}

/// Only the phone page and what it loads; the desktop interface is not handed out.
fn page(app: &AppHandle, request: Request, url: &str) {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let file = if path == "/" { "remote.html" } else { path.trim_start_matches('/') };
    let allowed = file == "remote.html" || (file.starts_with("assets/") && !file.contains(".."));
    // an unknown name is otherwise answered with the desktop's own page
    let desktop = app.asset_resolver().get("index.html".into()).map(|a| a.bytes);
    match allowed.then(|| app.asset_resolver().get(file.into())).flatten().filter(|a| Some(&a.bytes) != desktop.as_ref()) {
        Some(asset) => reply(request, 200, &asset.mime_type.clone(), asset.bytes),
        _ => reply(request, 404, "text/plain", b"Not found".to_vec()),
    }
}

fn api(app: &AppHandle, mut request: Request, secret: &str) {
    let given = request.headers().iter().find(|h| h.field.equiv("Authorization")).map(|h| h.value.as_str().to_string()).unwrap_or_default();
    if !given.strip_prefix("Bearer ").is_some_and(|t| same(t, secret)) {
        thread::sleep(Duration::from_millis(300));
        return reply(request, 401, "text/plain", b"Not paired".to_vec());
    }
    let mut text = String::new();
    if request.as_reader().take(LIMIT + 1).read_to_string(&mut text).is_err() || text.len() as u64 > LIMIT {
        return reply(request, 413, "text/plain", b"Too long".to_vec());
    }
    let Ok(body) = serde_json::from_str::<serde_json::Value>(&text) else { return reply(request, 400, "text/plain", b"Not JSON".to_vec()) };
    let state = app.state::<Remote>();
    let rid = state.next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    state.waiting.lock().unwrap().insert(rid, tx);
    let _ = app.emit_to("main", "remote-call", Call { rid, body });
    let answer = rx.recv_timeout(Duration::from_secs(20));
    state.waiting.lock().unwrap().remove(&rid);
    match answer {
        Ok(json) => reply(request, 200, "application/json", json.into_bytes()),
        Err(_) => reply(request, 504, "text/plain", b"Harnesser did not answer".to_vec()),
    }
}

fn stop(remote: &Remote) {
    if let Some((server, thread, _)) = remote.server.lock().unwrap().take() {
        server.unblock();
        let _ = thread.join();
    }
}

fn info(remote: &Remote) -> Result<Info, String> {
    Ok(match remote.server.lock().unwrap().as_ref() {
        // the token goes after #, which a browser never sends to a server or writes in its logs
        Some((_, _, url)) => Info { on: true, url: url.clone(), link: format!("{url}/#t={}", token(false)?) },
        None => Info { on: false, url: String::new(), link: String::new() },
    })
}

/// `reach` is "off", "local", "tailscale" or "lan".
#[tauri::command]
pub async fn remote_set(app: AppHandle, reach: String) -> Result<Info, String> {
    let remote = app.state::<Remote>();
    stop(&remote);
    if reach != "off" {
        let (bind, shown) = addresses(&reach)?;
        let secret = token(false)?;
        let server = Arc::new(Server::http((bind.as_str(), PORT)).map_err(|e| format!("Port {PORT}: {e}"))?);
        let (listener, handle) = (server.clone(), app.clone());
        let thread = thread::spawn(move || {
            for request in listener.incoming_requests() {
                let (app, secret) = (handle.clone(), secret.clone());
                thread::spawn(move || {
                    let url = request.url().to_string();
                    match request.method() {
                        Method::Post if url == "/api" => api(&app, request, &secret),
                        Method::Get => page(&app, request, &url),
                        _ => reply(request, 405, "text/plain", b"No".to_vec()),
                    }
                });
            }
        });
        *remote.server.lock().unwrap() = Some((server, thread, format!("http://{shown}:{PORT}")));
    }
    info(&remote)
}

#[tauri::command]
pub fn remote_info(remote: State<Remote>) -> Result<Info, String> { info(&remote) }

/// A new token: every device paired before has to be paired again.
#[tauri::command]
pub async fn remote_forget(app: AppHandle, reach: String) -> Result<Info, String> {
    stop(&app.state::<Remote>());
    token(true)?;
    remote_set(app, reach).await
}

#[tauri::command]
pub fn remote_reply(remote: State<Remote>, rid: u64, json: String) {
    if let Some(tx) = remote.waiting.lock().unwrap().remove(&rid) { let _ = tx.send(json); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_comparison() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }

    #[test]
    fn local_only_stays_on_this_computer() {
        assert_eq!(addresses("local").unwrap().0, "127.0.0.1");
        assert!(addresses("anything").is_err());
    }
}
