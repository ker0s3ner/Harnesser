//! Keeps websites in Harnesser. Whatever the app starts finds our `open` and `$BROWSER` first; they
//! leave the address in a folder that the app watches, and the built-in browser shows it.
use std::{collections::HashMap, fs, io::{Read, Write}, net::{TcpListener, TcpStream}, path::{Path, PathBuf}, time::Duration};
use tauri::{AppHandle, Emitter};

/// Web pages are handed to the app; everything else still goes to the system's own opener.
const SHIM: &str = r#"#!/bin/sh
name=${0##*/}
[ "$name" = harnesser-open ] && name=$([ -x /usr/bin/open ] && echo open || echo xdg-open)
page() { t=$(mktemp "$HX_OPEN_DIR/XXXXXX") && printf '%s' "$1" >"$t" && mv "$t" "$t.url" && found=1; }
# an html file opened with options (-R, -e, -a Editor) is not a request to browse it
plain=1; prev=
for a; do
  case $a in -a) ;; -*) plain= ;; esac
  [ "$prev" = -a ] && [ "${a##*/}" != harnesser-open ] && plain=
  prev=$a
done
found=
for a; do
  case $a in
    http://*|https://*|localhost:*|127.0.0.1:*) page "$a" ;;
    file://*.html|file://*.htm) page "$a" ;;
    *.html|*.htm|*.pdf|*.docx|*.xlsx|*.xlsm|*.pptx|*.odt|*.ods|*.odp|*.csv|*.tsv|*.ipynb) [ -n "$plain" ] && [ -f "$a" ] && case $a in /*) page "$a" ;; *) page "$PWD/$a" ;; esac ;;
  esac
done
[ -n "$found" ] && exit 0
exec "/usr/bin/$name" "$@"
"#;

/// Login shells rebuild PATH and put /usr/bin first, so zsh also gets `open` as a function.
const ZSHENV: &str = r#"if [[ -n $HX_ZDOTDIR ]]; then ZDOTDIR=$HX_ZDOTDIR; else unset ZDOTDIR; fi
[[ -f ${ZDOTDIR:-$HOME}/.zshenv ]] && . ${ZDOTDIR:-$HOME}/.zshenv
open() { "$HX_BIN/open" "$@" }
_hx_path() { path=("$HX_BIN" ${path:#$HX_BIN}) }
autoload -Uz add-zsh-hook && add-zsh-hook precmd _hx_path
"#;

fn spool() -> PathBuf { crate::store::dir().join("open") }

/// Writes the scripts and points every child process at them. Call before any thread starts.
#[cfg(unix)]
pub fn install() {
    use std::os::unix::fs::PermissionsExt;
    let (bin, zsh, spool) = (crate::store::dir().join("bin"), crate::store::dir().join("zsh"), spool());
    let _ = fs::remove_dir_all(&spool);
    if [&bin, &zsh, &spool].iter().any(|d| fs::create_dir_all(d).is_err()) { return; }
    for name in ["open", "xdg-open", "harnesser-open"] {
        let file = bin.join(name);
        if fs::write(&file, SHIM).and_then(|_| fs::set_permissions(&file, fs::Permissions::from_mode(0o755))).is_err() { return; }
    }
    if fs::write(zsh.join(".zshenv"), ZSHENV).is_err() { return; }
    // started from our own terminal, or restarted, ZDOTDIR is already ours: keeping it as yours would make .zshenv source itself
    match std::env::var_os("ZDOTDIR") {
        Some(own) if own != zsh => std::env::set_var("HX_ZDOTDIR", own),
        Some(_) => {}
        None => std::env::remove_var("HX_ZDOTDIR"),
    }
    if std::env::var_os("HX_ZDOTDIR").is_some_and(|d| d == zsh) { std::env::remove_var("HX_ZDOTDIR"); }
    std::env::set_var("ZDOTDIR", zsh);
    std::env::set_var("HX_OPEN_DIR", spool);
    std::env::set_var("BROWSER", bin.join("harnesser-open"));
    let path = std::env::var_os("PATH").unwrap_or_default();
    if let Ok(joined) = std::env::join_paths(std::iter::once(bin.clone()).chain(std::env::split_paths(&path))) {
        std::env::set_var("PATH", joined);
    }
    std::env::set_var("HX_BIN", bin);
}

#[cfg(not(unix))]
pub fn install() {}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut served = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_millis(250));
            for file in fs::read_dir(spool()).into_iter().flatten().flatten().map(|e| e.path()) {
                if file.extension().is_none_or(|x| x != "url") { continue; }
                let asked = fs::read_to_string(&file).unwrap_or_default();
                let _ = fs::remove_file(&file);
                // a document goes to the app's own viewers rather than to a page
                if asked.starts_with('/') && !is_page(&asked) { let _ = app.emit_to("main", "open-file", asked); continue; }
                let url = match asked.strip_prefix("file://") {
                    Some(p) => local(&decode(p.split(['?', '#']).next().unwrap_or(p)), &mut served),
                    None if asked.starts_with('/') => local(&asked, &mut served),
                    None => Some(asked),
                };
                if let Some(url) = url { let _ = app.emit_to("main", "open-url", url); }
            }
        }
    });
}

fn is_page(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    p.ends_with(".html") || p.ends_with(".htm")
}

/// An html file as an address: its folder is served on a port of its own, so relative and
/// root-relative links both work.
fn local(path: &str, served: &mut HashMap<PathBuf, u16>) -> Option<String> {
    let file = fs::canonicalize(path).ok()?;
    let root = file.parent()?.to_path_buf();
    let port = match served.get(&root) {
        Some(p) => *p,
        None => {
            let p = serve(root.clone()).ok()?;
            served.insert(root, p);
            p
        }
    };
    Some(format!("http://127.0.0.1:{port}/{}", encode(&file.file_name()?.to_string_lossy())))
}

fn serve(root: PathBuf) -> std::io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let root = root.clone();
            std::thread::spawn(move || answer(stream, &root, port));
        }
    });
    Ok(port)
}

fn answer(mut stream: TcpStream, root: &Path, port: u16) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut head = Vec::new();
    let mut buf = [0u8; 2048];
    while head.len() < 16_384 && !head.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut buf) { Ok(n) if n > 0 => head.extend_from_slice(&buf[..n]), _ => return }
    }
    let head = String::from_utf8_lossy(&head);
    // another site's name pointed at this address must not get the files
    let ours = head.lines().any(|l| l.to_ascii_lowercase() == format!("host: 127.0.0.1:{port}"));
    let asked = head.split_whitespace().nth(1).unwrap_or("/");
    let body = if ours { find(root, &decode(asked.split(['?', '#']).next().unwrap_or("/"))) } else { None };
    let (status, kind, body) = match body {
        Some(path) => match fs::read(&path) {
            Ok(bytes) => ("200 OK", mime(&path), bytes),
            Err(_) => ("404 Not Found", "text/plain", b"not found".to_vec()),
        },
        None => ("404 Not Found", "text/plain", b"not found".to_vec()),
    };
    let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", body.len());
    let _ = stream.write_all(&body);
}

/// The file a request means, if it is inside the folder and not hidden.
fn find(root: &Path, asked: &str) -> Option<PathBuf> {
    let rel = asked.trim_start_matches('/');
    if rel.split('/').any(|part| part.starts_with('.')) { return None; }
    let mut path = fs::canonicalize(root.join(rel)).ok()?;
    if path.is_dir() { path = fs::canonicalize(path.join("index.html")).ok()?; }
    (path.starts_with(root) && path.is_file()).then_some(path)
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn decode(s: &str) -> String {
    let (b, mut out, mut i) = (s.as_bytes(), Vec::new(), 0);
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_only_its_folder() {
        let tmp = std::env::temp_dir().join(format!("harnesser-open-{}", std::process::id()));
        fs::create_dir_all(tmp.join("site")).unwrap();
        fs::write(tmp.join("secret"), "s").unwrap();
        fs::write(tmp.join("site/a page.html"), "hi").unwrap();
        fs::write(tmp.join("site/.env"), "k").unwrap();
        let url = local(tmp.join("site/a page.html").to_str().unwrap(), &mut HashMap::new()).unwrap();
        let port: u16 = url.split([':', '/']).nth(4).unwrap().parse().unwrap();
        let get = |path: &str, host: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        };
        let own = format!("127.0.0.1:{port}");
        assert!(get("/a%20page.html", &own).ends_with("hi"));
        for bad in ["/../secret", "/%2e%2e/secret", "/.env"] { assert!(get(bad, &own).starts_with("HTTP/1.1 404")); }
        assert!(get("/a%20page.html", "evil.example").starts_with("HTTP/1.1 404"));
        fs::remove_dir_all(tmp).unwrap();
    }
}
