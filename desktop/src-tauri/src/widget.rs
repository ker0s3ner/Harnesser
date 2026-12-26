//! Serves the HTML a reply draws. A frame filled directly would inherit the app's rules, which allow no
//! inline script; served from here a page gets its own: scripts run, and nothing at all leaves it.
use std::{collections::VecDeque, hash::{DefaultHasher, Hash, Hasher}, sync::Mutex};
use tauri::{http, Manager};

const RULES: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
                     img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
const KEPT: usize = 200;
/// A React artifact carries its libraries with it, so pages are bounded by total size as well as number.
const ROOM: usize = 40_000_000;

#[derive(Default)]
pub struct Widgets(Mutex<VecDeque<(String, String)>>);

impl Widgets {
    fn put(&self, html: String) -> String {
        let mut hash = DefaultHasher::new();
        html.hash(&mut hash);
        let id = format!("{:016x}", hash.finish());
        let mut all = self.0.lock().unwrap();
        all.retain(|(k, _)| *k != id);
        all.push_back((id.clone(), html));
        while all.len() > KEPT || (all.len() > 1 && all.iter().map(|(_, v)| v.len()).sum::<usize>() > ROOM) { all.pop_front(); }
        id
    }

    fn get(&self, id: &str) -> Option<String> {
        self.0.lock().unwrap().iter().find(|(k, _)| k == id).map(|(_, v)| v.clone())
    }
}

#[tauri::command]
pub fn widget_put(store: tauri::State<Widgets>, html: String) -> Result<String, String> {
    if html.len() > 6_000_000 { return Err("too large".into()); }
    let id = store.put(html);
    // Windows' webview reaches app schemes through a made-up http host
    Ok(if cfg!(windows) { format!("http://widget.localhost/{id}") } else { format!("widget://localhost/{id}") })
}

pub fn serve<R: tauri::Runtime>(ctx: tauri::UriSchemeContext<'_, R>, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    // only the app's own window: a page open in the browser tab has no business here
    let found = (ctx.webview_label() == "main").then(|| ctx.app_handle().state::<Widgets>().get(request.uri().path().trim_start_matches('/'))).flatten();
    http::Response::builder()
        .status(if found.is_some() { 200 } else { 404 })
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", RULES)
        .header("X-Content-Type-Options", "nosniff")
        .body(found.unwrap_or_default().into_bytes())
        .expect("fixed headers")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_latest() {
        let w = Widgets::default();
        let first = w.put("first".into());
        assert_eq!(w.put("first".into()), first);
        for i in 0..KEPT { w.put(i.to_string()); }
        assert_eq!(w.get(&first), None);
        assert_eq!(w.0.lock().unwrap().len(), KEPT);
    }
}
