//! Updates come from the GitHub releases of this project. The plugin only installs a download
//! whose signature matches the public key in tauri.conf.json.
use serde::Serialize;
use tauri::AppHandle;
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
    let update = latest(&app).await?.ok_or("Already up to date")?;
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart()
}
