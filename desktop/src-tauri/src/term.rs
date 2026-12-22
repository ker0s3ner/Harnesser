use base64::{engine::general_purpose::STANDARD as B64, Engine};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::{collections::HashMap, io::{Read, Write}, sync::Mutex};
use tauri::{AppHandle, Emitter, State};

struct Term { master: Box<dyn MasterPty + Send>, writer: Box<dyn Write + Send>, killer: Box<dyn ChildKiller + Send + Sync> }

#[derive(Default)]
pub struct Terms(Mutex<HashMap<String, Term>>);

#[derive(Serialize, Clone)]
struct PtyEvent { id: String, data: Option<String> } // None = the shell exited

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(20), rows: rows.max(5), pixel_width: 0, pixel_height: 0 }
}

#[tauri::command]
pub fn pty_open(app: AppHandle, state: State<Terms>, id: String, cwd: String, cols: u16, rows: u16) -> Result<(), String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let mut cmd = {
        let mut c = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()));
        c.args(["-i", "-l"]);
        c
    };
    #[cfg(windows)]
    let mut cmd = CommandBuilder::new("powershell.exe");
    cmd.cwd(crate::procs::workdir(&cwd));
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    state.0.lock().unwrap().insert(id.clone(), Term { master: pair.master, writer, killer });
    std::thread::spawn(move || {
        let mut buf = [0u8; 16384];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 { break; }
            let _ = app.emit_to("main", "pty", PtyEvent { id: id.clone(), data: Some(B64.encode(&buf[..n])) });
        }
        let _ = child.wait();
        let _ = app.emit_to("main", "pty", PtyEvent { id, data: None });
    });
    Ok(())
}

#[tauri::command]
pub fn pty_write(state: State<Terms>, id: String, data: String) {
    if let Some(t) = state.0.lock().unwrap().get_mut(&id) { let _ = t.writer.write_all(data.as_bytes()); }
}

#[tauri::command]
pub fn pty_resize(state: State<Terms>, id: String, cols: u16, rows: u16) {
    if let Some(t) = state.0.lock().unwrap().get(&id) { let _ = t.master.resize(size(cols, rows)); }
}

#[tauri::command]
pub fn pty_close(state: State<Terms>, id: String) {
    if let Some(mut t) = state.0.lock().unwrap().remove(&id) { let _ = t.killer.kill(); }
}
