//! iOS Simulator (macOS with Xcode): list, boot, mirror the screen, open links, appearance.
//! Apple's `simctl` cannot send taps; interaction happens in the Simulator window itself.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use tokio::process::Command;

#[derive(Serialize)]
pub struct Device { udid: String, name: String, runtime: String, booted: bool }

async fn simctl(args: &[&str]) -> Result<Vec<u8>, String> {
    if !cfg!(target_os = "macos") { return Err("The iOS Simulator only exists on macOS".into()); }
    let out = Command::new("xcrun").arg("simctl").args(args).output().await.map_err(|e| e.to_string())?;
    if out.status.success() { Ok(out.stdout) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

fn udid_ok(u: &str) -> Result<&str, String> {
    if u.len() == 36 && u.chars().all(|c| c.is_ascii_hexdigit() || c == '-') { Ok(u) } else { Err("bad device id".into()) }
}

#[tauri::command]
pub async fn sim_list() -> Result<Vec<Device>, String> {
    let raw = simctl(&["list", "devices", "available", "-j"]).await?;
    let v: serde_json::Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for (runtime, list) in v["devices"].as_object().into_iter().flatten() {
        let runtime = runtime.rsplit('.').next().unwrap_or("").replacen('-', " ", 1).replace('-', ".");
        for d in list.as_array().into_iter().flatten() {
            out.push(Device {
                udid: d["udid"].as_str().unwrap_or("").into(),
                name: d["name"].as_str().unwrap_or("").into(),
                runtime: runtime.clone(),
                booted: d["state"] == "Booted",
            });
        }
    }
    out.sort_by(|a, b| b.booted.cmp(&a.booted).then(b.runtime.cmp(&a.runtime)));
    Ok(out)
}

#[tauri::command]
pub async fn sim_boot(udid: String) -> Result<(), String> {
    let r = simctl(&["boot", udid_ok(&udid)?]).await;
    match r { Err(e) if !e.contains("current state: Booted") => Err(e), _ => Ok(()) }
}

#[tauri::command]
pub async fn sim_shot(udid: String) -> Result<String, String> {
    let file = std::env::temp_dir().join(format!("aiterm-sim-{}.jpg", std::process::id()));
    let path = file.to_string_lossy().to_string();
    simctl(&["io", udid_ok(&udid)?, "screenshot", "--type=jpeg", &path]).await?;
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&file);
    Ok(B64.encode(bytes))
}

#[tauri::command]
pub async fn sim_action(udid: String, action: String, value: String) -> Result<(), String> {
    let id = udid_ok(&udid)?;
    match action.as_str() {
        "openurl" if value.contains("://") => simctl(&["openurl", id, &value]).await.map(|_| ()),
        "appearance" if value == "dark" || value == "light" => simctl(&["ui", id, "appearance", &value]).await.map(|_| ()),
        "window" => Command::new("open").args(["-a", "Simulator"]).status().await.map(|_| ()).map_err(|e| e.to_string()),
        _ => Err("unknown action".into()),
    }
}
