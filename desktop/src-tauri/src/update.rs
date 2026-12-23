//! Updates come from the GitHub releases of this project. The plugin only installs a download
//! whose signature matches the public key in tauri.conf.json.
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
pub struct Available { version: String, notes: String }

async fn latest(app: &AppHandle) -> Result<Option<Update>, String> {
    app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<Available>, String> {
    Ok(latest(&app).await?.map(|u| Available { version: u.version.clone(), notes: u.body.clone().unwrap_or_default() }))
}

#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    // an app run from the disk image, or before being moved, sits somewhere that can't be written to
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.display().to_string();
    if cfg!(target_os = "macos") && (exe.starts_with("/Volumes/") || exe.contains("/AppTranslocation/")) {
        return Err("Drag Harnesser into Applications, open it from there, then update.".into());
    }
    let update = latest(&app).await?.ok_or("Already up to date")?;
    let (handle, mut got, mut shown) = (app.clone(), 0u64, 0u64);
    update.download_and_install(move |chunk, total| {
        got += chunk as u64;
        let percent = total.map_or(0, |t| got * 100 / t.max(1)).min(100);
        if percent != shown { shown = percent; let _ = handle.emit_to("main", "update-progress", percent); }
    }, || {}).await.map_err(|e| e.to_string())?;
    app.restart()
}
