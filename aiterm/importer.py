"""Chats from elsewhere: ChatGPT, Claude and Gemini export files, and the logs Claude Code and Codex keep here.
The same rules as desktop/src/importer.ts, so a chat gets the same id from either app."""
from __future__ import annotations

import html
import json
import re
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

LONG = 20_000
WANTED = re.compile(r"(^|/)(conversations(-\d+)?|MyActivity|My Activity)\.json$")
WRAPPER = re.compile(r"^\s*(<|Caveat:|# AGENTS\.md|\[Request interrupted)")


def _secs(v) -> float:
    if isinstance(v, (int, float)):
        return v / 1000 if v >= 1e12 else float(v)
    try:
        return datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _words(content) -> str:
    """Text out of a string, or a list of blocks of which only the written ones count."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    got = [b if isinstance(b, str) else b.get("text", "") if b.get("type") in ("text", "input_text", "output_text") else ""
           for b in content]
    return "\n\n".join(x for x in got if x)


def _chat(source, cid, title, turns, updated):
    turns = [(r, t[:LONG]) for r, t in turns if t.strip()]
    if not turns:
        return None
    if cid is None:  # a stable stand-in for files that give their conversations no id
        h = 5381
        for ch in str(title) + turns[0][1] + str(updated):
            h = ((h * 33) ^ ord(ch)) & 0xFFFFFFFF
        cid = format(h, "x")
    title = str(title or "").strip() or next((t for r, t in turns if r == "user"), "Imported chat").strip()
    return {"id": "i" + re.sub(r"[^a-zA-Z0-9]", "", f"{source}{cid}")[:60], "title": title.split("\n")[0][:60],
            "source": source, "updated": updated or time.time(), "turns": turns, "cwd": "", "session": ""}


def _chatgpt(c):
    """ChatGPT keeps a tree of every edit and retry: follow the branch that was on screen."""
    nodes, turns, seen = c["mapping"], [], set()
    at = c.get("current_node") or next(reversed(nodes), None)
    while at and at not in seen:
        seen.add(at)
        node = nodes.get(at) or {}
        m = node.get("message") or {}
        role = (m.get("author") or {}).get("role")
        content = m.get("content") or {}
        if (role in ("user", "assistant") and not (m.get("metadata") or {}).get("is_visually_hidden_from_conversation")
                and content.get("content_type") in ("text", "multimodal_text")):
            turns.append((role, "\n".join(p for p in content.get("parts") or [] if isinstance(p, str))))
        at = node.get("parent")
    return _chat("ChatGPT", c.get("conversation_id") or c.get("id"), c.get("title"), turns[::-1],
                 _secs(c.get("update_time") or c.get("create_time")))


def _plain(markup: str) -> str:
    markup = re.sub(r"<(br|/p|/li|/h\d|/pre|/tr)\s*/?>", "\n", markup, flags=re.I)
    markup = re.sub(r"<li[^>]*>", "- ", markup, flags=re.I)
    return re.sub(r"\n{3,}", "\n\n", html.unescape(re.sub(r"<[^>]+>", "", markup))).strip()


def _gemini(items):
    """Google Takeout lists single prompts, not conversations: each day becomes one chat."""
    days: dict = {}
    for a in sorted(items, key=lambda a: _secs(a.get("time"))):
        if not re.search("gemini|bard", a.get("header", ""), re.I):
            continue
        said = _plain("\n".join(h.get("html", "") for h in a.get("safeHtmlItem") or []))
        if not said:
            continue
        at = _secs(a.get("time"))
        day = datetime.fromtimestamp(at, timezone.utc).strftime("%Y-%m-%d")
        turns = days.setdefault(day, [[], at])
        turns[0] += [("user", re.sub(r"^Prompted\s+", "", str(a.get("title", "")))), ("assistant", said)]
        turns[1] = at
    return [c for day, (turns, at) in days.items() if (c := _chat("Gemini", day, f"Gemini, {day}", turns, at))]


def from_export(data) -> list:
    items = data if isinstance(data, list) else data.get("conversations") if isinstance(data.get("conversations"), list) else [data]
    items = [c for c in items if isinstance(c, dict)]
    if any(a.get("header") and a.get("time") for a in items):
        return _gemini(items)
    out = []
    for c in items:
        if c.get("mapping"):
            out.append(_chatgpt(c))
        elif "chat_messages" in c:
            turns = [("user" if m.get("sender") == "human" else "assistant", _words(m.get("content")) or m.get("text") or "")
                     for m in c["chat_messages"]]
            out.append(_chat("Claude", c.get("uuid"), c.get("name"), turns, _secs(c.get("updated_at") or c.get("created_at"))))
        else:  # the plain role/content shape many other tools write
            turns = c.get("messages") or (c.get("chat") or {}).get("messages")
            if isinstance(turns, list):
                turns = [(m["role"], _words(m.get("content") or m.get("text"))) for m in turns
                         if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
                out.append(_chat("Other", c.get("id"), c.get("title") or c.get("name"), turns,
                                 _secs(c.get("updated_at") or c.get("timestamp"))))
    return [c for c in out if c]


def from_file(path: Path) -> list:
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as z:
            texts = [z.read(n) for n in z.namelist() if WANTED.search(n)]
    else:
        texts = [path.read_bytes()]
    return [c for t in texts for c in from_export(json.loads(t))]


def from_log(source: str, path: Path):
    """A session log. Tool calls, injected context and helper agents are left out."""
    turns: list = []
    session = cwd = title = ""
    updated = 0.0
    with path.open(errors="replace") as f:
        for line in f:
            if len(line) > 300_000:
                continue
            try:
                r = json.loads(line)
            except ValueError:
                continue
            kind, p = r.get("type"), r.get("payload") or {}
            role = body = None
            if source == "Codex":
                if kind == "session_meta":
                    session, cwd = p.get("id", ""), p.get("cwd", "")
                    if isinstance(p.get("source"), dict) and p["source"].get("subagent"):
                        return None
                if kind == "response_item" and p.get("type") == "message" and p.get("role") in ("user", "assistant"):
                    role, body = p["role"], _words(p.get("content"))
            else:
                if kind == "custom-title":
                    title = r.get("customTitle", "")
                if kind not in ("user", "assistant") or r.get("isSidechain") or r.get("isMeta") or r.get("isCompactSummary"):
                    continue
                session, cwd = session or r.get("sessionId", ""), cwd or r.get("cwd", "")
                role, body = kind, _words((r.get("message") or {}).get("content"))
            if not body or (role == "user" and WRAPPER.match(body)):
                continue
            updated = max(updated, _secs(r.get("timestamp")))
            if turns and role == "assistant" and turns[-1][0] == role:
                turns[-1] = (role, turns[-1][1] + "\n\n" + body)
            else:
                turns.append((role, body))
    made = _chat(source, session, title, turns, updated) if session else None
    if made:
        made.update(cwd=cwd, session=session)
    return made


def from_logs(limit: int = 100) -> list:
    home = Path.home()
    files = [("Claude Code", p) for p in (home / ".claude/projects").glob("*/*.jsonl")]
    files += [("Codex", p) for p in (home / ".codex/sessions").rglob("*.jsonl")]
    files.sort(key=lambda f: f[1].stat().st_mtime, reverse=True)
    out = []
    for source, path in files[:limit]:
        try:
            if made := from_log(source, path):
                out.append(made)
        except OSError:
            pass
    return out
