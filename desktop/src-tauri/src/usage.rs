//! Token counts read from the logs the assistants keep on this computer. Nothing leaves it.
use crate::procs::home;
use serde::Serialize;
use serde_json::Value;
use std::{collections::{hash_map::DefaultHasher, HashMap, HashSet}, hash::{Hash, Hasher},
    io::{BufRead, BufReader}, path::{Path, PathBuf}, sync::Mutex, time::UNIX_EPOCH};

#[derive(Clone, Default)]
struct Event { key: u64, hour: i64, model: String, input: u64, read: u64, write: u64, write_long: u64, output: u64, thinking: u64 }

type Cache = HashMap<PathBuf, (u64, u64, Vec<Event>)>;
static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

#[derive(Serialize)]
pub struct Row { hour: i64, provider: &'static str, model: String, session: u32,
    input: u64, read: u64, write: u64, write_long: u64, output: u64, thinking: u64 }

fn hash(x: impl Hash) -> u64 { let mut h = DefaultHasher::new(); x.hash(&mut h); h.finish() }

/// Hours since 1970 of a `2026-01-31T13:45:00Z` time stamp.
fn hour_of(stamp: &str) -> Option<i64> {
    let n = |a: usize, b: usize| stamp.get(a..b)?.parse::<i64>().ok();
    let (y, m, d, h) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?);
    let y = if m <= 2 { y - 1 } else { y };
    let yoe = y.rem_euclid(400);
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let days = y.div_euclid(400) * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some(days * 24 + h)
}

fn num(v: &Value) -> u64 { v.as_u64().unwrap_or(0) }

fn claude_line(line: &str, out: &mut Vec<Event>) {
    if !line.contains("\"usage\"") { return; }
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    let (m, u) = (&v["message"], &v["message"]["usage"]);
    let (Some(model), Some(hour)) = (m["model"].as_str(), v["timestamp"].as_str().and_then(hour_of)) else { return };
    if !u.is_object() || model.starts_with('<') { return; }
    let write = num(&u["cache_creation_input_tokens"]);
    let write_long = num(&u["cache_creation"]["ephemeral_1h_input_tokens"]).min(write);
    out.push(Event {
        // one reply is logged once per block, and resumed sessions copy it into new files
        key: hash((m["id"].as_str(), v["requestId"].as_str())),
        hour, model: model.to_string(), input: num(&u["input_tokens"]), read: num(&u["cache_read_input_tokens"]),
        write: write - write_long, write_long, output: num(&u["output_tokens"]),
        thinking: num(&u["output_tokens_details"]["thinking_tokens"]),
    });
}

fn codex_line(line: &str, model: &mut String, out: &mut Vec<Event>) {
    let context = line.contains("\"turn_context\"");
    if !context && !line.contains("\"token_count\"") { return; }
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    if v["type"] == "turn_context" {
        if let Some(m) = v["payload"]["model"].as_str() { *model = m.to_string(); }
        return;
    }
    let info = &v["payload"]["info"];
    let (last, total) = (&info["last_token_usage"], &info["total_token_usage"]);
    let Some(hour) = v["timestamp"].as_str().and_then(hour_of) else { return };
    if !last.is_object() || model.is_empty() { return; }
    let (input, read, write) = (num(&last["input_tokens"]), num(&last["cached_input_tokens"]), num(&last["cache_write_input_tokens"]));
    out.push(Event {
        // forks and resumes replay earlier counts: the running totals identify a request
        key: hash((num(&total["input_tokens"]), num(&total["cached_input_tokens"]), num(&total["output_tokens"]), input, num(&last["output_tokens"]))),
        hour, model: model.clone(), input: input.saturating_sub(read + write), read, write, write_long: 0,
        output: num(&last["output_tokens"]), thinking: num(&last["reasoning_output_tokens"]),
    });
}

fn parse(path: &Path, codex: bool) -> Vec<Event> {
    let mut out = Vec::new();
    let Ok(file) = std::fs::File::open(path) else { return out };
    let reader: Box<dyn std::io::Read> = if path.extension().is_some_and(|e| e == "zst") {
        match zstd::stream::read::Decoder::new(file) { Ok(d) => Box::new(d), Err(_) => return out }
    } else {
        Box::new(file)
    };
    let mut model = String::new();
    for line in BufReader::with_capacity(1 << 20, reader).lines().map_while(Result::ok) {
        if codex { codex_line(&line, &mut model, &mut out) } else { claude_line(&line, &mut out) }
    }
    out
}

fn logs(dir: &Path, depth: u8, since: u64, found: &mut Vec<(PathBuf, u64, u64)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let path = e.path();
        if meta.is_dir() {
            if depth > 0 { logs(&path, depth - 1, since, found); }
        } else if path.to_string_lossy().ends_with(".jsonl") || path.to_string_lossy().ends_with(".jsonl.zst") {
            let changed = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            if changed >= since { found.push((path, changed, meta.len())); }
        }
    }
}

fn opencode(since_ms: i64, rows: &mut Rows) {
    let data = std::env::var("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|_| home().join(".local/share"));
    let Ok(db) = rusqlite::Connection::open_with_flags(data.join("opencode/opencode.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else { return };
    let Ok(mut q) = db.prepare("select session_id, time_created, data from message where time_created >= ?1") else { return };
    let Ok(found) = q.query_map([since_ms], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?))) else { return };
    for (session, at, data) in found.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&data) else { continue };
        let t = &v["tokens"];
        let (Some(model), true) = (v["modelID"].as_str(), v["role"] == "assistant" && t.is_object()) else { continue };
        let thinking = num(&t["reasoning"]);
        rows.add("opencode", hash(&session), &Event {
            key: 0, hour: at / 3_600_000, model: model.to_string(), input: num(&t["input"]), read: num(&t["cache"]["read"]),
            write: num(&t["cache"]["write"]), write_long: 0, output: num(&t["output"]) + thinking, thinking,
        });
    }
}

#[derive(Default)]
struct Rows { map: HashMap<(i64, &'static str, String, u32), [u64; 6]>, sessions: HashMap<u64, u32> }

impl Rows {
    fn add(&mut self, provider: &'static str, session: u64, e: &Event) {
        if e.input + e.read + e.write + e.write_long + e.output == 0 { return; }
        let next = self.sessions.len() as u32;
        let id = *self.sessions.entry(session).or_insert(next);
        let t = self.map.entry((e.hour, provider, e.model.clone(), id)).or_default();
        for (sum, v) in t.iter_mut().zip([e.input, e.read, e.write, e.write_long, e.output, e.thinking]) { *sum += v; }
    }
}

fn scan(days: u64) -> Vec<Row> {
    let now = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let since = now.saturating_sub(days * 86_400);
    let from = |var: &str, default: &str| std::env::var(var).map(PathBuf::from).unwrap_or_else(|_| home().join(default));
    let claude = from("CLAUDE_CONFIG_DIR", ".claude");
    let codex = from("CODEX_HOME", ".codex");
    let mut rows = Rows::default();
    let mut guard = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let cache = guard.get_or_insert_with(HashMap::new);
    for (provider, dirs, is_codex) in [("claude", vec![claude.join("projects")], false),
        ("codex", vec![codex.join("sessions"), codex.join("archived_sessions")], true)] {
        let mut files = Vec::new();
        for d in dirs { logs(&d, 5, since, &mut files); }
        files.sort();
        let mut seen = HashSet::new();
        for (path, changed, size) in files {
            let entry = cache.entry(path.clone()).or_insert((0, 0, Vec::new()));
            if (entry.0, entry.1) != (changed, size) { *entry = (changed, size, parse(&path, is_codex)); }
            // a reply's counts grow while it streams, so the last line of a request is the true one
            let mut last: HashMap<u64, &Event> = HashMap::new();
            for e in &entry.2 { last.insert(e.key, e); }
            // subagent logs belong to the session folder above them
            let stem = path.parent().filter(|p| p.ends_with("subagents")).and_then(Path::parent).unwrap_or(&path);
            let session = hash(stem.file_stem());
            for (key, e) in last {
                if e.hour >= (since / 3600) as i64 && seen.insert(key) { rows.add(provider, session, e); }
            }
        }
    }
    opencode((since * 1000) as i64, &mut rows);
    rows.map.into_iter().map(|((hour, provider, model, session), t)| Row {
        hour, provider, model, session, input: t[0], read: t[1], write: t[2], write_long: t[3], output: t[4], thinking: t[5],
    }).collect()
}

#[tauri::command]
pub async fn usage_scan() -> Result<Vec<Row>, String> {
    tauri::async_runtime::spawn_blocking(|| scan(90)).await.map_err(|e| e.to_string())
}

/// Public list prices (the LiteLLM project's table), kept for a day.
#[tauri::command]
pub async fn usage_prices() -> Result<String, String> {
    let path = crate::store::dir().join("prices.json");
    let fresh = path.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() < 86_400);
    if !fresh {
        let url = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
        if let Ok(text) = crate::tools::run("curl", &["-fsSL", "--max-time", "20", url], None, 25).await {
            if serde_json::from_str::<Value>(&text).is_ok() {
                let _ = std::fs::create_dir_all(crate::store::dir());
                let _ = std::fs::write(&path, &text);
            }
        }
    }
    std::fs::read_to_string(path).map_err(|_| "prices could not be downloaded".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hours() {
        assert_eq!(hour_of("1970-01-02T01:00:00Z"), Some(25));
        assert_eq!(hour_of("2026-03-01T00:00:00Z"), Some(1_772_323_200 / 3600));
    }

    /// `cargo test --release -- --ignored --nocapture` prints totals from this computer's own logs.
    #[test]
    #[ignore]
    fn real_logs() {
        let t = std::time::Instant::now();
        let rows = scan(90);
        let mut sum: std::collections::BTreeMap<(&str, String), [u64; 4]> = Default::default();
        for r in &rows {
            let s = sum.entry((r.provider, r.model.clone())).or_default();
            for (a, b) in s.iter_mut().zip([r.input, r.read, r.write + r.write_long, r.output]) { *a += b; }
        }
        println!("{} rows in {:?}", rows.len(), t.elapsed());
        if let Ok(to) = std::env::var("USAGE_DUMP") { std::fs::write(to, serde_json::to_string(&rows).unwrap()).unwrap(); }
        for (k, v) in sum { println!("{k:?} input {} read {} write {} output {}", v[0], v[1], v[2], v[3]); }
    }
}
