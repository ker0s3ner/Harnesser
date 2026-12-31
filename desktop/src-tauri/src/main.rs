#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Harnesser desktop: the native side. It runs the assistant CLIs, terminals, browser webviews and the
//! iOS Simulator. All provider-specific logic (arguments, output parsing) lives in the interface.

mod agent;
mod browser;
mod changes;
mod codex;
mod logs;
mod maps;
#[cfg(target_os = "macos")]
mod memguard;
mod news;
mod opener;
mod procs;
mod remote;
mod sim;
mod store;
mod team;
mod term;
mod titles;
mod tools;
mod trackers;
mod models;
mod voice;
mod update;
mod usage;
mod widget;

use tauri::Manager;

fn main() {
    procs::fix_path(); // apps opened from Finder / Explorer don't inherit the shell's PATH
    opener::install(); // websites stay in the built-in browser
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(procs::Procs::default())
        .manage(remote::Remote::default())
        .manage(voice::Speech::default())
        .manage(term::Terms::default())
        .manage(widget::Widgets::default())
        .manage(team::Team::default())
        .register_uri_scheme_protocol("widget", widget::serve)
        .setup(|app| { opener::watch(app.handle().clone()); procs::guard_memory(app.handle().clone()); team::resume(app.handle().clone()); Ok(()) })
        .invoke_handler(tauri::generate_handler![
            procs::env_info, procs::proc_start, procs::acp_allow, procs::acp_start, procs::proc_capture, procs::shell_start, procs::proc_stdin, procs::proc_eof,
            procs::proc_kill, procs::http_get, procs::http_stream,
            term::pty_open, term::pty_write, term::pty_resize, term::pty_close,
            browser::browser_open, browser::browser_bounds, browser::browser_nav, browser::browser_close, browser::browser_eval,
            agent::agent_read, agent::agent_bytes, agent::agent_export, agent::agent_write, agent::agent_list, agent::agent_search, agent::agent_open, agent::agent_thumbnail,
            sim::sim_list, sim::sim_boot, sim::sim_shot, sim::sim_action,
            store::store_read, store::store_write, store::store_backup, store::blob_put, store::blob_get, store::memory_append, store::chat_log,
            store::import_scan, logs::log_list, logs::log_read, store::save_image, store::fs_list, store::fs_read, store::codex_limits,
            usage::usage_scan, usage::usage_prices, codex::codex_account, codex::codex_reset, news::news, titles::page_title, changes::git_snapshot, changes::git_changes,
            trackers::tracker_save, trackers::tracker_forget, trackers::tracker_status, trackers::tracker_items,
            tools::pick_folder, tools::notify, tools::gh_list, tools::gh_mine,
            voice::voice_ready, voice::voice_download, voice::voice_transcribe, models::hf_search, models::hf_files, tools::provider_updates, tools::provider_update,
            update::app_version, update::update_check, update::update_install,
            widget::widget_put,
            maps::map_tile,
            remote::remote_set, remote::remote_info, remote::remote_forget, remote::remote_reply,
            team::team_device, team::team_info, team::team_peers, team::team_pending, team::team_approve, team::team_create, team::team_join, team::team_leave, team::team_publish, team::team_sync,
        ])
        .build(tauri::generate_context!())
        .expect("Harnesser failed to start")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event { app.state::<procs::Procs>().kill_all(); }
        });
}
