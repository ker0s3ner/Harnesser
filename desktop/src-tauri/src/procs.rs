use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, process::Stdio, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, process::Command, sync::mpsc};

/// The only programs the interface may start through proc_start / proc_capture.
const ALLOWED: &[&str] = &["claude", "codex", "gemini", "agy", "opencode", "qwen", "ollama", "lms", "aider", "git"];

/// The catalogue of protocol agents, the same file the interface reads.
const CATALOGUE: &str = include_str!("../../src/acp-agents.json");

fn catalogued() -> Vec<String> {
    let list: serde_json::Value = serde_json::from_str(CATALOGUE).unwrap_or_default();
    list.as_array().into_iter().flatten().flat_map(|a| a["bins"].as_array().cloned().unwrap_or_default())
        .filter_map(|b| b.as_str().map(String::from)).collect()
}

enum Ctl { Input(String), Eof, Kill }

#[derive(Default)]
pub struct Procs(Mutex<HashMap<String, mpsc::UnboundedSender<Ctl>>>, Mutex<HashMap<u32, String>>, Mutex<Vec<String>>);

impl Procs {
    /// On quit: a dev server left running by an agent goes too.
    pub fn kill_all(&self) {
        for (pid, _) in self.1.lock().unwrap().drain() { kill_tree(pid); }
    }
}

#[derive(Serialize, Clone)]
struct ProcEvent { id: String, kind: &'static str, data: String }

#[derive(Serialize)]
pub struct EnvInfo { os: &'static str, arch: &'static str, home: String, scratch: String, bins: Vec<String> }

pub fn fix_path() {
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        if let Ok(out) = std::process::Command::new(shell)
            .args(["-ilc", "printf '\\n__P__%s\\n' \"$PATH\""])
            .stdin(Stdio::null())
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(p) = text.lines().find_map(|l| l.strip_prefix("__P__")) {
                std::env::set_var("PATH", p);
            }
        }
    }
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn workdir(cwd: &str) -> PathBuf {
    let p = PathBuf::from(cwd);
    if p.is_dir() { p } else { home() }
}

fn resolve(bin: &str) -> Result<PathBuf, String> {
    if !ALLOWED.contains(&bin) {
        return Err(format!("{bin} is not a program Harnesser runs"));
    }
    which::which(bin).map_err(|_| format!("{bin} is not installed"))
}

fn base(program: &PathBuf) -> Command {
    let mut c = Command::new(program);
    c.kill_on_drop(true);
    #[cfg(unix)]
    c.process_group(0);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // no console window
    c
}

fn kill_tree(pid: u32) {
    #[cfg(unix)]
    unsafe { libc::killpg(pid as i32, libc::SIGKILL); }
    #[cfg(windows)]
    { let _ = std::process::Command::new("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output(); }
}

fn emit(app: &AppHandle, id: &str, kind: &'static str, data: String) {
    let _ = app.emit_to("main", "proc", ProcEvent { id: id.into(), kind, data });
}

/// Several times a second, while chats are running anything: a runaway can take gigabytes in one.
pub fn guard_memory(app: AppHandle) {
    #[cfg(target_os = "macos")]
    std::thread::spawn(move || {
        let limit = crate::memguard::limit();
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let running = app.state::<Procs>().1.lock().unwrap().clone();
            if running.is_empty() { continue; }
            let roots: Vec<u32> = running.keys().copied().collect();
            for (root, stopped) in crate::memguard::sweep(&roots, limit) {
                let gb = |bytes: u64| bytes as f64 / (1u64 << 30) as f64;
                let text = format!("Harnesser stopped {} at {:.1} GB of memory (the limit is {:.0} GB).", stopped.name, gb(stopped.bytes), gb(limit));
                if let Some(id) = running.get(&root) { emit(&app, id, "memory", text); }
            }
        }
    });
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Run a command, streaming complete lines ("out"/"err") or raw chunks, then "exit" with the code.
fn launch(app: AppHandle, id: String, mut cmd: Command, stdin: Option<String>, keep_stdin: bool, lines: bool) -> Result<(), String> {
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let (tx, mut rx) = mpsc::unbounded_channel();
    app.state::<Procs>().0.lock().unwrap().insert(id.clone(), tx);
    tauri::async_runtime::spawn(async move {
        let pid = child.id().unwrap_or(0);
        if pid > 0 { app.state::<Procs>().1.lock().unwrap().insert(pid, id.clone()); }
        let mut input = child.stdin.take();
        if let (Some(text), Some(w)) = (stdin, input.as_mut()) {
            let _ = w.write_all(text.as_bytes()).await;
        }
        if !keep_stdin {
            input = None; // closes the pipe so the CLI sees end of input
        }
        let readers: Vec<_> = [
            ("out", child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>)),
            ("err", child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Send + Unpin>)),
        ]
        .into_iter()
        .filter_map(|(kind, r)| r.map(|mut r| {
            let (app, id) = (app.clone(), id.clone());
            tauri::async_runtime::spawn(async move {
                let mut pending: Vec<u8> = Vec::new();
                let mut buf = [0u8; 8192];
                while let Ok(n) = r.read(&mut buf).await {
                    if n == 0 { break; }
                    if !lines {
                        emit(&app, &id, kind, String::from_utf8_lossy(&buf[..n]).into_owned());
                        continue;
                    }
                    pending.extend_from_slice(&buf[..n]);
                    while let Some(i) = pending.iter().position(|b| *b == b'\n') {
                        let line: Vec<u8> = pending.drain(..=i).collect();
                        emit(&app, &id, kind, String::from_utf8_lossy(&line[..i]).into_owned());
                    }
                }
                if !pending.is_empty() {
                    emit(&app, &id, kind, String::from_utf8_lossy(&pending).into_owned());
                }
            })
        }))
        .collect();
        let status = loop {
            tokio::select! {
                s = child.wait() => break s,
                msg = rx.recv() => match msg {
                    Some(Ctl::Input(t)) => { if let Some(w) = input.as_mut() { let _ = w.write_all(t.as_bytes()).await; } }
                    Some(Ctl::Eof) => input = None,
                    _ => { kill_tree(pid); break child.wait().await; }
                }
            }
        };
        for r in readers {
            let _ = tokio::time::timeout(Duration::from_secs(2), r).await;
        }
        app.state::<Procs>().0.lock().unwrap().remove(&id);
        app.state::<Procs>().1.lock().unwrap().remove(&pid);
        let code = status.ok().and_then(|s| s.code()).unwrap_or(-1);
        emit(&app, &id, "exit", code.to_string());
    });
    Ok(())
}

#[tauri::command]
pub fn env_info() -> EnvInfo {
    let mut bins: Vec<String> = ALLOWED.iter().chain(["xcrun"].iter()).map(|b| b.to_string()).chain(catalogued())
        .filter(|b| which::which(b).is_ok()).collect();
    // only a full Xcode has the Simulator; the command line tools alone have xcrun but no simctl
    if cfg!(target_os = "macos") && std::process::Command::new("xcrun").args(["-f", "simctl"]).output().is_ok_and(|o| o.status.success()) {
        bins.push("simctl".into());
    }
    // where basic chats run, so they never sit in one of the user's own folders
    let scratch = crate::store::dir().join("chat");
    let _ = std::fs::create_dir_all(&scratch);
    EnvInfo { scratch: scratch.display().to_string(), os: std::env::consts::OS, arch: std::env::consts::ARCH, home: home().display().to_string(), bins }
}

#[tauri::command]
pub async fn proc_start(app: AppHandle, id: String, bin: String, args: Vec<String>, stdin: String, cwd: String) -> Result<(), String> {
    let mut c = base(&resolve(&bin)?);
    c.args(args).current_dir(workdir(&cwd));
    if bin == "claude" {
        c.env("CLAUDE_CODE_ENABLE_TASKS", "0"); // one TodoWrite call carries the whole list
        // builds and test runs can take far longer than Claude Code's own 2 and 10 minute limits
        for (name, ms) in [("BASH_DEFAULT_TIMEOUT_MS", "600000"), ("BASH_MAX_TIMEOUT_MS", "7200000")] {
            if std::env::var_os(name).is_none() { c.env(name, ms); }
        }
    }
    if bin == "qwen" {
        // Qwen Code insists on a key even when it talks to a local Ollama, which ignores it.
        let local = std::fs::read_to_string(home().join(".qwen/settings.json")).unwrap_or_default();
        if local.contains("127.0.0.1:11434") || local.contains("localhost:11434") {
            c.env("OPENAI_API_KEY", "ollama").env("OPENAI_BASE_URL", "http://127.0.0.1:11434/v1");
        }
    }
    // Claude Code asks for permission over its own input, so that stays open until it is done
    let asks = bin == "claude" && c.as_std().get_args().any(|a| a == "--permission-prompt-tool");
    launch(app, id, c, Some(stdin), asks, true)
}

/// Agents of the user's own: remembered for this run so they can be started, returning those that exist.
#[tauri::command]
pub fn acp_allow(state: State<Procs>, programs: Vec<String>) -> Vec<String> {
    let there = programs.iter().filter(|p| which::which(p).is_ok()).cloned().collect();
    *state.2.lock().unwrap() = programs;
    there
}

/// An agent that speaks the Agent Client Protocol: lines both ways until it is killed.
#[tauri::command]
pub async fn acp_start(app: AppHandle, id: String, bin: String, args: Vec<String>, env: HashMap<String, String>, cwd: String) -> Result<(), String> {
    if !catalogued().contains(&bin) && !app.state::<Procs>().2.lock().unwrap().contains(&bin) {
        return Err(format!("{bin} is not a program Harnesser runs"));
    }
    let program = which::which(&bin).map_err(|_| format!("{bin} is not installed"))?;
    let mut c = base(&program);
    c.args(args).envs(env).current_dir(workdir(&cwd));
    launch(app, id, c, None, true, true)
}

#[tauri::command]
pub async fn proc_capture(bin: String, args: Vec<String>) -> Result<String, String> {
    let mut c = base(&resolve(&bin)?);
    c.args(args).stdin(Stdio::null());
    let out = tokio::time::timeout(Duration::from_secs(60), c.output())
        .await
        .map_err(|_| "timed out".to_string())?
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() { Ok(text) } else { Err(format!("{text}{}", String::from_utf8_lossy(&out.stderr))) }
}

/// `!command` typed by the user in a chat.
#[tauri::command]
pub async fn shell_start(app: AppHandle, id: String, command: String, cwd: String) -> Result<(), String> {
    #[cfg(unix)]
    let mut c = {
        let mut c = base(&PathBuf::from(std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into())));
        c.args(["-lc", &command]);
        c
    };
    #[cfg(windows)]
    let mut c = {
        let mut c = base(&PathBuf::from("powershell.exe"));
        c.args(["-NoLogo", "-NoProfile", "-Command", &command]);
        c
    };
    c.current_dir(workdir(&cwd));
    launch(app, id, c, None, true, false)
}

#[tauri::command]
pub fn proc_stdin(state: State<Procs>, id: String, data: String) {
    if let Some(tx) = state.0.lock().unwrap().get(&id) { let _ = tx.send(Ctl::Input(data)); }
}

#[tauri::command]
pub fn proc_eof(state: State<Procs>, id: String) {
    if let Some(tx) = state.0.lock().unwrap().get(&id) { let _ = tx.send(Ctl::Eof); }
}

#[tauri::command]
pub fn proc_kill(state: State<Procs>, id: String) {
    if let Some(tx) = state.0.lock().unwrap().get(&id) { let _ = tx.send(Ctl::Kill); }
}

/// Local model servers only.
fn local_url(url: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    match (u.scheme(), u.host_str()) {
        ("http", Some("127.0.0.1" | "localhost")) => Ok(u),
        _ => Err("only http://127.0.0.1 and http://localhost are allowed".into()),
    }
}

#[tauri::command]
pub async fn http_get(url: String) -> Result<String, String> {
    let r = reqwest::Client::new().get(local_url(&url)?).timeout(Duration::from_millis(900)).send().await;
    r.map_err(|e| e.to_string())?.text().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn http_stream(app: AppHandle, id: String, url: String, body: String) -> Result<(), String> {
    let url = local_url(&url)?;
    let (tx, mut rx) = mpsc::unbounded_channel();
    app.state::<Procs>().0.lock().unwrap().insert(id.clone(), tx);
    tauri::async_runtime::spawn(async move {
        let run = async {
            let mut r = reqwest::Client::new().post(url).header("content-type", "application/json").body(body)
                .send().await.map_err(|e| e.to_string())?;
            if !r.status().is_success() {
                return Err(format!("HTTP {}: {}", r.status(), r.text().await.unwrap_or_default()));
            }
            let mut pending: Vec<u8> = Vec::new();
            while let Some(chunk) = r.chunk().await.map_err(|e| e.to_string())? {
                pending.extend_from_slice(&chunk);
                while let Some(i) = pending.iter().position(|b| *b == b'\n') {
                    let line: Vec<u8> = pending.drain(..=i).collect();
                    emit(&app, &id, "out", String::from_utf8_lossy(&line[..i]).into_owned());
                }
            }
            if !pending.is_empty() { emit(&app, &id, "out", String::from_utf8_lossy(&pending).into_owned()); }
            Ok::<(), String>(())
        };
        let code = tokio::select! {
            r = run => match r { Ok(()) => "0", Err(e) => { emit(&app, &id, "err", e); "1" } },
            _ = rx.recv() => "-1",
        };
        app.state::<Procs>().0.lock().unwrap().remove(&id);
        emit(&app, &id, "exit", code.into());
    });
    Ok(())
}
