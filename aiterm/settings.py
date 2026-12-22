"""User settings (~/.config/aiterm/settings.json): theme, colours, layout, prompts, behaviour."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Optional

THEMES = {
    "graphite": dict(bg="#0a0a0a", panel="#0e0e0e", input="#232323", input2="#2c2c2c",
                     line="#1d1d1d", line2="#3a3a3a", text="#e6e6e6", dim="#6b6b6b"),
    "black": dict(bg="#000000", panel="#050505", input="#171717", input2="#202020",
                  line="#161616", line2="#303030", text="#ececec", dim="#666666"),
    "midnight": dict(bg="#0a0e16", panel="#0d121c", input="#1a2130", input2="#232b3d",
                     line="#161d2b", line2="#2f3a52", text="#e4e9f5", dim="#6a7590"),
    "slate": dict(bg="#131518", panel="#17191d", input="#262a30", input2="#30353d",
                  line="#202328", line2="#3b4048", text="#e8eaed", dim="#7a8088"),
    "forest": dict(bg="#0a100c", panel="#0d1510", input="#1c2820", input2="#26352a",
                   line="#16211a", line2="#2f4636", text="#e6efe8", dim="#6a8070"),
}

PULSES = {
    "Blue": "#4a9dff", "Cyan": "#3fd0e0", "Purple": "#a78bfa", "Green": "#4ade80",
    "Orange": "#fb923c", "Pink": "#f472b6",
}

LANGUAGES = {
    "en": "English", "lt": "Lietuvių", "es": "Español", "fr": "Français", "de": "Deutsch",
    "pt": "Português", "it": "Italiano", "ru": "Русский", "zh": "中文", "ja": "日本語", "ko": "한국어",
}

# action -> (default key, label). Escape (interrupt / close) is fixed.
KEYMAP = {
    "new": ("ctrl+t", "New chat"),
    "next": ("ctrl+n", "Next chat"),
    "prev": ("ctrl+p", "Previous chat"),
    "sidebar": ("ctrl+b", "Show / hide the sidebar"),
    "context": ("ctrl+g", "Show / hide the context panel"),
    "effort": ("ctrl+e", "Effort slider"),
    "model": ("ctrl+l", "Model & provider menu"),
    "settings": ("f2", "Settings"),
    "tracker": ("f3", "Tracker"),
    "split": ("f4", "Split: another chat"),
    "term": ("f5", "Split: terminal"),
    "pane": ("f6", "Focus the next pane"),
    "closepane": ("f7", "Close this pane"),
    "quit": ("ctrl+q", "Quit"),
}

THINKING = {"kawaii": "Kawaii buddy", "wave": "Equaliser wave", "dots": "Minimal dots"}

DEFAULTS = {
    "theme": "graphite",
    "pulse": "#4a9dff",          # colour of the "work in progress" pulse
    "accent": "#d97757",         # focus / highlights
    "sidebar_width": 32,
    "context_width": 36,
    "show_logo": True,
    "show_context": True,
    "instructions": "",          # standing instructions sent with every chat (both providers)
    "snippets": "## review\nReview the changes in this project for bugs, edge cases and unclear code. "
                "Be specific and prioritise.\n\n## explain\nExplain this like I'm new to the codebase: "
                "what it does, how the pieces connect, and where to start reading.\n",
    "default_provider": "",      # "" = first installed
    "default_effort": "",
    "auto": True,                # switch provider automatically when one hits its limit
    "yolo": False,
    "memory": True,              # share memory/briefing with Claude + Codex
    "language": "en",            # interface language; the AI is also asked to reply in it
    "keys": {},                  # overrides of KEYMAP
    "thinking": "kawaii",        # kawaii | wave | dots
    "animate_input": True,       # the input box glows / shifts colour on xhigh and max effort
    "show_limits": True,         # session + weekly usage bars above the input
    "bell": True,                # terminal bell when a long answer finishes
    "vim": False,                # vim keys in the input box
    "show_tools": True,          # show the "⚙ tool" lines in chats
    "confirm_quit": False,       # ask twice before quitting
    "shell_interactive": True,   # `!cmd` loads your interactive shell config (aliases, PATH)
    "terminal_shell": "",        # shell for terminal panes ("" = $SHELL)
    "split_hides_context": True,
    "recent_count": 5,           # recently used models at the top of the model picker
    "local_ctx": 8192,           # context window for Ollama / llama.cpp
    "temperature": 0.7,          # local models
    "ollama_url": "http://127.0.0.1:11434",
    "lmstudio_url": "http://127.0.0.1:1234",
    "llamacpp_url": "",          # "" = start a private llama-server when needed
    "hidden_providers": "",      # comma separated keys to leave out of the picker
}

HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


class Settings:
    def __init__(self, file: Path):
        self.file = Path(file)
        self.data: dict = dict(DEFAULTS)
        try:
            self.data.update(json.loads(self.file.read_text()))
        except Exception:
            pass

    def __getitem__(self, k: str):
        return self.data.get(k, DEFAULTS.get(k))

    def __setitem__(self, k: str, v) -> None:
        self.data[k] = v

    def save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.data, indent=1))

    # ---- theme -----------------------------------------------------------------
    @property
    def colors(self) -> dict:
        t = dict(THEMES.get(self["theme"], THEMES["graphite"]))
        t["accent"] = self["accent"] if HEX.match(str(self["accent"])) else DEFAULTS["accent"]
        t["pulse"] = self["pulse"] if HEX.match(str(self["pulse"])) else DEFAULTS["pulse"]
        return t

    def key(self, action: str) -> str:
        return (self["keys"] or {}).get(action) or KEYMAP[action][0]

    def css_vars(self) -> dict:
        return {f"ai-{k}": v for k, v in self.colors.items()}

    # ---- saved prompts ("## name" blocks) --------------------------------------
    def snippet_map(self) -> dict[str, str]:
        out: dict[str, str] = {}
        name: Optional[str] = None
        buf: list[str] = []
        for line in str(self["snippets"]).splitlines():
            m = re.match(r"^##\s+(.+?)\s*$", line)
            if m:
                if name:
                    out[name] = "\n".join(buf).strip()
                name, buf = m.group(1), []
            elif name is not None:
                buf.append(line)
        if name:
            out[name] = "\n".join(buf).strip()
        return {k: v for k, v in out.items() if v}


def pulse_hex(colour: str, t: float) -> str:
    """Colour for a pulsing dot: oscillates between a dim and a bright version of `colour`."""
    import math
    c = colour.lstrip("#")
    r, g, b = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
    k = 0.30 + 0.70 * (0.5 + 0.5 * math.sin(t * 4.2))
    return f"#{int(r * k):02x}{int(g * k):02x}{int(b * k):02x}"
