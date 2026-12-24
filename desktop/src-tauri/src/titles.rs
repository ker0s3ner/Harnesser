//! The real title of a cited page. Asked only for a source you point at or list, never just for showing a reply.
use crate::tools::run;
use tauri::Url;

/// Public web addresses only: a link in a reply must not reach this computer or the network around it.
fn public(url: &str) -> Option<Url> {
    let mut u = Url::parse(url).ok()?;
    let host = u.host_str()?.to_ascii_lowercase();
    let named = host.contains('.') && !host.starts_with('[') && host.parse::<std::net::IpAddr>().is_err();
    if !matches!(u.scheme(), "http" | "https") || !named || host.ends_with(".local") || host.ends_with(".localhost") { return None; }
    // a PDF has no title to read; arXiv keeps one on the paper's page
    if host == "arxiv.org" && u.path().starts_with("/pdf/") {
        let paper = u.path().replacen("/pdf/", "/abs/", 1).trim_end_matches(".pdf").to_string();
        u.set_path(&paper);
    }
    Some(u)
}

/// What the page calls itself, still with its HTML entities.
fn find(page: &str) -> Option<String> {
    // ASCII lowercasing keeps every byte where it was, so positions match the original
    let low = page.to_ascii_lowercase();
    let meta = |name: &str| {
        let at = low.find(&format!("=\"{name}\""))?;
        let tag = low[..at].rfind('<')?..at + low[at..].find('>')?;
        let value = tag.start + low[tag.clone()].find("content=\"")? + 9;
        Some(&page[value..value + page[value..].find('"')?])
    };
    let title = || {
        let open = low.find("<title")?;
        let from = open + low[open..].find('>')? + 1;
        Some(&page[from..from + low[from..].find("</title")?])
    };
    let found = meta("citation_title").or_else(|| meta("og:title")).or_else(title)?;
    let tidy: String = found.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    (!tidy.is_empty()).then_some(tidy)
}

#[tauri::command]
pub async fn page_title(url: String) -> Result<String, String> {
    let u = public(&url).ok_or("not a public page")?;
    let page = run("curl", &["-fsSLg", "--compressed", "--proto", "=http,https", "--proto-redir", "=http,https",
        "--max-redirs", "5", "--max-time", "8", "--max-filesize", "3000000", u.as_str()], None, 10).await?;
    find(&page).ok_or_else(|| "no title".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_titles_from_public_pages_only() {
        assert_eq!(find("<head><TITLE>\n  A &amp; B\n</TITLE></head>").as_deref(), Some("A &amp; B"));
        assert_eq!(find(r#"<title>Site</title><meta property="og:title" content="Ūla’s paper">"#).as_deref(), Some("Ūla’s paper"));
        assert_eq!(find("%PDF-1.7"), None);
        for bad in ["http://localhost:3000", "http://192.168.1.1/x", "http://[::1]/", "file:///etc/hosts", "http://nas.local/"] {
            assert!(public(bad).is_none(), "{bad}");
        }
        assert_eq!(public("https://arxiv.org/pdf/2508.10925.pdf").unwrap().as_str(), "https://arxiv.org/abs/2508.10925");
    }
}
