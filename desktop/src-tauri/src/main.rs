#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Harnesser desktop: the native side. It runs the assistant CLIs, terminals, browser webviews and the
//! iOS Simulator. All provider-specific logic (arguments, output parsing) lives in the interface.

mod browser;
mod procs;
mod sim;
mod store;
mod term;
mod tools;
mod update;

fn main() {
    procs::fix_path(); // apps opened from Finder / Explorer don't inherit the shell's PATH
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(procs::Procs::default())
        .manage(term::Terms::default())
        .invoke_handler(tauri::generate_handler![
            procs::env_info, procs::proc_start, procs::proc_capture, procs::shell_start, procs::proc_stdin,
            procs::proc_kill, procs::http_get, procs::http_stream,
            term::pty_open, term::pty_write, term::pty_resize, term::pty_close,
            browser::browser_open, browser::browser_bounds, browser::browser_nav, browser::browser_close,
            sim::sim_list, sim::sim_boot, sim::sim_shot, sim::sim_action,
            store::store_read, store::store_write, store::memory_append, store::chat_log,
            store::import_scan, store::save_image, store::fs_list, store::fs_read, store::codex_limits,
            tools::pick_folder, tools::gh_list, tools::provider_updates, tools::provider_update,
            update::app_version, update::update_check, update::update_install,
        ])
        .run(tauri::generate_context!())
        .expect("Harnesser failed to start");
}
