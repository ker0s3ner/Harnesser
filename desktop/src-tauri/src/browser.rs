//! Browser panes are real child webviews laid over the pane. They have no IPC access.
use serde::Serialize;
use tauri::{webview::PageLoadEvent, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

#[derive(Serialize, Clone)]
struct Nav { id: String, url: String, loading: bool }

fn web(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| e.to_string())?;
    if matches!(u.scheme(), "http" | "https") { Ok(u) } else { Err("only web pages can be opened".into()) }
}

/// Keeps what the page logged as an error, so the agent can read it.
const ERRORS: &str = r#"(()=>{const log=(window.__hxErrors=[]),add=(m)=>{if(log.length<30)log.push(String(m).slice(0,300))};
addEventListener('error',(e)=>add(e.message||('failed to load '+(e.target.src||e.target.href))),true);
addEventListener('unhandledrejection',(e)=>add(e.reason));
const own=console.error;console.error=(...a)=>{add(a.join(' '));own.apply(console,a)}})()"#;

fn label(id: &str) -> String { format!("browser-{id}") }

/// Many desktop sites stop reflowing below about 800px and scroll sideways: shrink them to fit a narrow pane.
fn fit(width: f64) -> f64 { (width / 800.0).clamp(0.65, 1.0) }

#[tauri::command]
pub async fn browser_open(app: AppHandle, id: String, url: String, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    let window = app.get_window("main").ok_or("no window")?;
    let (handle, pane) = (app.clone(), id.clone());
    let builder = WebviewBuilder::new(label(&id), WebviewUrl::External(web(&url)?))
        .initialization_script(ERRORS)
        .on_navigation(|u| matches!(u.scheme(), "http" | "https" | "about"))
        .on_page_load(move |_, p| {
            let loading = matches!(p.event(), PageLoadEvent::Started);
            let _ = handle.emit_to("main", "nav", Nav { id: pane.clone(), url: p.url().to_string(), loading });
        });
    let view = window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(1.0), h.max(1.0))).map_err(|e| e.to_string())?;
    let _ = view.set_zoom(fit(w));
    Ok(())
}

#[tauri::command]
pub async fn browser_bounds(app: AppHandle, id: String, x: f64, y: f64, w: f64, h: f64, visible: bool) -> Result<(), String> {
    let Some(v) = app.get_webview(&label(&id)) else { return Ok(()) };
    if !visible { return v.hide().map_err(|e| e.to_string()); }
    v.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    v.set_size(LogicalSize::new(w.max(1.0), h.max(1.0))).map_err(|e| e.to_string())?;
    let _ = v.set_zoom(fit(w));
    v.show().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_nav(app: AppHandle, id: String, action: String, url: Option<String>) -> Result<(), String> {
    let v = app.get_webview(&label(&id)).ok_or("no page")?;
    match action.as_str() {
        "go" => v.navigate(web(&url.unwrap_or_default())?),
        "back" => v.eval("history.back()"),
        "forward" => v.eval("history.forward()"),
        _ => v.eval("location.reload()"),
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, id: String) {
    if let Some(v) = app.get_webview(&label(&id)) { let _ = v.close(); }
}

/// Runs a script in the page and returns its value as JSON. The page still has no way to call the app.
#[tauri::command]
pub async fn browser_eval(app: AppHandle, id: String, js: String) -> Result<String, String> {
    let v = app.get_webview(&label(&id)).ok_or("no page is open")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    v.eval_with_callback(js, move |value| {
        if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) { let _ = tx.send(value); }
    }).map_err(|e| e.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(10), rx)
        .await.map_err(|_| "the page did not answer".to_string())?.map_err(|e| e.to_string())
}
