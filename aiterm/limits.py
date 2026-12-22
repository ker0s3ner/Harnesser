"""Usage limits for the status bars: the 5-hour session window and the weekly window, per provider/model.

No API keys and no extra requests: both CLIs already record their rate-limit state locally
(Claude in its session logs / stream events, Codex in its rollout files), so we read the latest.
"""
from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from rich.cells import cell_len
from rich.text import Text

from .i18n import t as tr


@dataclass
class Window:
    label: str          # "session" | "weekly" | "weekly · opus"
    used: float         # 0..1 of the window already spent
    resets: float       # epoch seconds (0 = unknown)

    @property
    def left(self) -> float:
        return max(0.0, 1.0 - self.used)


def _balanced(text: str, start: int) -> Optional[str]:
    """The {...} object starting at text[start] (a '{'), or None."""
    depth = 0
    for i in range(start, min(len(text), start + 6000)):
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def _tail(path: Path, n: int = 1_500_000) -> str:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - n))
            return f.read().decode("utf-8", "ignore")
    except OSError:
        return ""


def _newest(pattern_root: Path, glob: str, count: int) -> list[Path]:
    try:
        files = [p for p in pattern_root.glob(glob) if p.is_file()]
    except OSError:
        return []
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return files[:count]


def _last_object(text: str, key: str) -> Optional[dict]:
    """Last JSON object following `"key":` in text (handles JSON that is itself escaped inside a string)."""
    text = text.replace('\\"', '"')
    pos = text.rfind(f'"{key}"')
    while pos != -1:
        m = re.compile(r'\s*:\s*\{').match(text, pos + len(key) + 2)
        if m:
            raw = _balanced(text, m.end() - 1)
            if raw and len(raw) > 4:
                try:
                    return json.loads(raw)
                except ValueError:
                    pass
        pos = text.rfind(f'"{key}"', 0, pos)
    return None


# ---------------------------------------------------------------- readers -------------
def claude_windows(live: Optional[dict] = None) -> dict:
    """{window name: {"utilization": 0..1, "resetsAt": epoch}} from the freshest source."""
    if live:
        return live
    return load_saved("claude")  # Claude only reports limits inside its own stream: remembered from the last turn


def codex_windows() -> dict:
    """Same shape as claude_windows(), from Codex's newest rollout (primary = 5h, secondary = weekly)."""
    for f in _newest(Path.home() / ".codex" / "sessions", "*/*/*/rollout-*.jsonl", 3):
        rl = _last_object(_tail(f), "rate_limits")
        if not rl:
            continue
        out = {}
        for part in ("primary", "secondary"):
            p = rl.get(part) or {}
            if "used_percent" not in p:
                continue
            mins = p.get("window_minutes") or (300 if part == "primary" else 10080)
            name = "five_hour" if mins <= 600 else "seven_day"
            out[name] = {"utilization": float(p["used_percent"]) / 100.0, "resetsAt": p.get("resets_at") or 0}
        if out:
            return out
    return {}


STORE: Optional[Path] = None   # set by the app: remembers the last reading between runs


def load_saved(provider: str) -> dict:
    try:
        d = json.loads(STORE.read_text())[provider]  # type: ignore[union-attr]
        return d if time.time() - d.get("_at", 0) < 7 * 86400 else {}
    except Exception:
        return {}


def save_live(provider: str, windows: dict) -> None:
    if not STORE or not windows:
        return
    try:
        data = json.loads(STORE.read_text()) if STORE.exists() else {}
    except Exception:
        data = {}
    data[provider] = dict(windows, _at=time.time())
    try:
        STORE.parent.mkdir(parents=True, exist_ok=True)
        STORE.write_text(json.dumps(data))
    except OSError:
        pass
    _cache.pop(provider, None)


_cache: dict[str, tuple[float, dict]] = {}


def windows_for(provider: str, model: str = "", live: Optional[dict] = None) -> list[Window]:
    """The two bars for this provider/model: [session, weekly] (a missing window is omitted)."""
    if provider not in ("claude", "codex"):
        return []
    now = time.time()
    key = provider
    hit = _cache.get(key)
    if live:
        raw = dict(load_saved(provider), **live)
    elif hit and now - hit[0] < 20:
        raw = hit[1]
    else:
        raw = claude_windows() if provider == "claude" else codex_windows()
        _cache[key] = (now, raw)

    def win(name: str, label: str) -> Optional[Window]:
        w = raw.get(name)
        if name.startswith("_") or not isinstance(w, dict):
            return None
        used = float(w.get("utilization") or 0)
        used = used / 100.0 if used > 1.0 else used
        resets = float(w.get("resetsAt") or 0)
        if resets and resets < now:  # that window has rolled over since the reading
            used = 0.0
        return Window(label, min(1.0, max(0.0, used)), resets)

    out: list[Window] = []
    s = win("five_hour", "session")
    if s:
        out.append(s)
    weekly = None
    m = (model or "").lower()
    for fam in ("opus", "sonnet", "haiku"):
        if fam in m:
            weekly = win(f"seven_day_{fam}", f"weekly · {fam}")
    w = weekly or win("seven_day", "weekly")
    if w:
        out.append(w)
    return out


def invalidate() -> None:
    _cache.clear()


# ---------------------------------------------------------------- rendering -----------
def _clock(epoch: float) -> str:
    if not epoch:
        return ""
    t = time.localtime(epoch)
    if epoch - time.time() > 20 * 3600:
        return time.strftime("%a %-I:%M%p", t).lower()
    return time.strftime("%H:%M", t)


def left_colour(left: float) -> str:
    return "#5fd7a0" if left > 0.5 else "#e0c45a" if left > 0.2 else "#f0716f"


def _label(lang: str, label: str) -> str:
    if label.startswith("session"):
        return tr(lang, "sessionbar")
    if label.startswith("weekly"):
        return tr(lang, "weekly") + label[len("weekly"):]
    return label


def render_bars(wins: list[Window], width: int = 22, lang: str = "en") -> Text:
    """Two depleting bars: the filled part is what is LEFT of the window."""
    t = Text()
    if not wins:
        t.append(tr(lang, "nolimits"), style="#5a5a5a")
        return t
    for i, w in enumerate(wins):
        if i:
            t.append("\n")
        col = left_colour(w.left)
        label = _label(lang, w.label)
        t.append(label + " " * max(1, 16 - cell_len(label)), style="#8a8a8a")
        full = w.left * width
        n = int(full)
        t.append("█" * n, style=col)
        if n < width:
            frac = full - n
            t.append(" ▏▎▍▌▋▊▉"[int(frac * 8)] if frac > 0.06 else "░", style=col if frac > 0.06 else "#2c2c2c")
            t.append("░" * (width - n - 1), style="#2c2c2c")
        t.append(f"  {w.left * 100:>3.0f}% {tr(lang, 'left')}", style=col)
        if w.resets:
            t.append(f"   {tr(lang, 'resets')} {_clock(w.resets)}", style="#5f5f5f")
    return t
