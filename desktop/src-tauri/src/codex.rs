//! Codex's own app server, asked for what is left of the plan and for saved limit resets.
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::Command};

async fn call(method: &str, params: Value) -> Result<Value, String> {
    let bin = which::which("codex").map_err(|_| "codex is not installed".to_string())?;
    let mut c = Command::new(bin);
    c.arg("app-server").current_dir(crate::procs::home()).kill_on_drop(true)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    let mut input = child.stdin.take().ok_or("no input")?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("no output")?).lines();
    let hello = [
        json!({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "harnesser", "title": "Harnesser", "version": env!("CARGO_PKG_VERSION")}}}),
        json!({"method": "initialized"}),
        json!({"id": 2, "method": method, "params": params}),
    ];
    for message in hello {
        input.write_all(format!("{message}\n").as_bytes()).await.map_err(|e| e.to_string())?;
    }
    tokio::time::timeout(Duration::from_secs(25), async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v["id"] != 2 { continue; }
            return match v.get("result") {
                Some(r) => Ok(r.clone()),
                None => Err(v["error"]["message"].as_str().unwrap_or("Codex refused").to_string()),
            };
        }
        Err("Codex closed without answering".to_string())
    })
    .await
    .map_err(|_| "Codex did not answer".to_string())?
}

#[tauri::command]
pub async fn codex_account() -> Result<Value, String> {
    call("account/rateLimits/read", json!({})).await
}

/// Spends one saved reset. Only ever called after the user confirms.
#[tauri::command]
pub async fn codex_reset(credit: Option<String>, key: String) -> Result<String, String> {
    let r = call("account/rateLimitResetCredit/consume", json!({"idempotencyKey": key, "creditId": credit})).await?;
    Ok(r["outcome"].as_str().unwrap_or("unknown").to_string())
}

#[cfg(test)]
mod tests {
    /// `cargo test codex -- --ignored --nocapture` reads this computer's own Codex limits.
    #[test]
    #[ignore]
    fn live_limits() {
        let r = tauri::async_runtime::block_on(super::codex_account()).unwrap();
        println!("{} {}", r["rateLimits"]["secondary"], r["rateLimitResetCredits"]);
    }
}
