"""Harnesser in the terminal: three-pane terminal workspace (chats | conversation | context)."""
from __future__ import annotations

import asyncio
import codecs
import colorsys
import json
import math
import os
import re
import shlex
import shutil
import signal
import subprocess
import termios
import time
import uuid
import zipfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Optional

from PIL import Image as PILImage
from rich.markup import escape
from rich.text import Text
from textual import events
from textual.app import App, ComposeResult
from textual.binding import Binding, BindingsMap
from textual.color import Color
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.message import Message
from textual.screen import ModalScreen
from textual.widgets import Button, Markdown, OptionList, Static, TextArea, Tree
from textual.widgets.option_list import Option

try:  # must be imported before the app starts so it can probe the terminal
    from textual_image.widget import Image as TImage
except Exception:  # pragma: no cover
    TImage = None

from . import __version__, changes, importer, limits, media, providers as prov_mod, vim as vimmod
from .i18n import LANG_NAMES, t as tr
from .dialogs import ConfirmDialog, ContextMenu, DragGhost, NameDialog, ProjectDialog
from .memory import Memory
from .screens import EffortScreen, ImagePreview, ModelPicker, SettingsScreen, TrackerScreen
from .terminal import TerminalPane, spawn
from .settings import KEYMAP, LANGUAGES, THEMES, Settings, pulse_hex
from .providers import ALIASES, CLOUD_PAIR, EFFORTS, PROVIDERS, Event, other, reset_clock
from .workspace import KINDS, Workspace

CONFIG_DIR = Path(os.environ.get("AITERM_HOME", Path.home() / ".config" / "aiterm"))
STATE_FILE = CONFIG_DIR / "state.json"
limits.STORE = CONFIG_DIR / "limits.json"

FULLSCREEN = {"vim", "nvim", "vi", "nano", "htop", "btop", "top", "less", "man", "ssh", "tmux",
              "fzf", "yazi", "claude", "codex", "lazygit", "python", "python3", "node", "irb"}

COMMAND_HELP = {
    "/provider": ("[name]", "switch the AI backend for this chat"),
    "/model": ("[name]", "pick from every model on this computer"),
    "/split": ("[chat title]", "open another chat beside this one"),
    "/vsplit": ("", "same as /split"),
    "/term": ("", "open a terminal pane"),
    "/unsplit": ("", "close the other panes"),
    "/vim": ("[on|off|edit|reload]", "vim keys and your init.lua"),
    "/effort": ("[low…max|off]", "open the effort slider (or set it directly)"),
    "/copy": ("[all]", "copy the last reply (or the whole chat)"),
    "/export": ("[path]", "save this chat as a markdown file"),
    "/retry": ("", "send your last message again"),
    "/search": ("<text>", "search every chat"),
    "/status": ("", "provider, model, effort, usage, location"),
    "/usage": ("[probe]", "session & weekly limits (probe = measure Claude now)"),
    "/theme": ("[name]", "list or switch the colour theme"),
    "/lang": ("[code]", "interface + reply language"),
    "/keys": ("", "show your keyboard shortcuts"),
    "/sidebar": ("", "show / hide the sidebar"),
    "/context": ("", "show / hide the context panel"),
    "/expand": ("", "unfold the whole sidebar"),
    "/collapse": ("", "fold every section and project"),
    "/q": ("", "close this pane (or quit)"),
    "/auto": ("[on|off]", "auto-switch provider when one hits its limit"),
    "/yolo": ("[on|off]", "skip permission prompts / sandbox"),
    "/new": ("[path]", "new chat (optionally filed in a project/folder)"),
    "/close": ("", "close this chat"),
    "/rename": ("<title>", "rename this chat"),
    "/clear": ("", "clear this conversation"),
    "/cd": ("<dir>", "change working directory"),
    "/show": ("<path>", "render an image, video, .md or .tex"),
    "/play": ("<video>", "play a video"),
    "/math": ("<latex>", "render LaTeX"),
    "/mk": ("<kind> <A/B/C>", "create a section / sub / project / folder"),
    "/mv": ("<A/B/C>", "file this chat in a project or folder"),
    "/rm": ("<A/B/C>", "delete a sidebar item (restorable)"),
    "/tree": ("", "show the workspace tree"),
    "/scan": ("", "add every ~/Dev folder as a project"),
    "/remember": ("<fact>", "save a fact for Claude and Codex"),
    "/note": ("<text>", "save a note on this project"),
    "/memory": ("", "memory status"),
    "/history": ("", "what you created / deleted"),
    "/restore": ("[name|#]", "bring back a deleted item"),
    "/ticket": ("<title>", "add a ticket to this project"),
    "/tickets": ("", "list this project's tickets"),
    "/tracker": ("", "open the project & ticket tracker"),
    "/settings": ("", "appearance, prompts, behaviour"),
    "/p": ("<name>", "insert a saved prompt"),
    "/import": ("[file|numbers]", "bring over chats from ChatGPT, Claude, Gemini, Claude Code, Codex"),
    "/pull": ("[model]", "download a local model with Ollama"),
    "/help": ("", "show help"),
    "/quit": ("", "quit"),
}
COMMANDS = list(COMMAND_HELP)

HELP = """\
Every tab is a chat with one of the assistants on this computer. Prefix `!cmd` runs a shell command from a chat (answer its
questions by typing in the box); `!!cmd` hands the terminal to a full-screen program (vim, htop, ssh…). Type `/` for commands.
**Panes:** `/split` another chat · `/term` a terminal · `F6` switch · `F7` close. **Vim:** `/vim on`, then `/vim edit` for init.lua.

| command | what it does |
|---|---|
| `/provider [name]` | claude, codex, gemini, antigravity, opencode, qwen, ollama, lmstudio, llamacpp |
| `/model [name]` | searchable picker: recent models first, then everything installed |
| `/effort [low…max]` | effort slider (or set it directly) |
| `/copy` `/export` `/retry` `/search t` | copy · save as markdown · resend · search all chats |
| `/status` `/usage` `/theme` `/lang` `/keys` | session info · limits · theme · language · shortcuts |
| `/sidebar` `/context` `/expand` `/collapse` | panels and folds |
| `/auto [on\\|off]` | auto-switch provider when one hits its usage limit |
| `/yolo [on\\|off]` | skip permission prompts / sandbox for tool use |
| `/new [path]` `/close` `/rename t` `/clear` | manage tabs (`/new` files the chat in the same place, or at `path`) |
| `/mk section\\|sub\\|project\\|folder A/B/C [--dir ~/x] [--desc t]` | create sidebar items |
| `/mv A/B/C` · `/rm A/B/C` · `/tree` | file this chat · delete an item (chats move to Inbox) · show the tree |
| `/history` · `/restore [name\\|#]` | what you created / deleted · bring a deleted item back |
| `/remember t` · `/note t` · `/memory` · `/scan` | save a fact · save a project note · memory status · find projects in ~/Dev |
| `/cd dir` | working directory |
| `/import` · `/import export.zip` · `/import 1,3-5` | list Claude Code and Codex chats, or an export file · bring those over |
| `/pull model` | download a local model with Ollama |
| `/show path` | render image, video, `.md` or `.tex` |
| `/play path` | play a video · `/math \\frac{a}{b}` renders LaTeX |

While a reply is running, what you send is queued; `esc` stops and puts the queue back in the box.
Images: `ctrl+v` pastes a clipboard image (or paste/drop an image file path) → thumbnail above the input; click it or backspace on an empty box to remove
Input: `enter` sends · `shift+enter` (or `ctrl+j`) new line · long lines wrap · `effort xhigh` flashes purple, `max` goes rainbow
Keys: see `/keys` — all of them can be changed in Settings ▸ Keybinds
"""


# ----------------------------------------------------------------- state -----------
@dataclass
class Session:
    id: str
    title: str = "New chat"
    mode: str = "chat"
    provider: str = "claude"
    models: dict = field(default_factory=dict)
    native: dict = field(default_factory=dict)  # provider -> native session id
    cwd: str = field(default_factory=os.getcwd)
    history: list = field(default_factory=list)  # [role, text, provider]
    effort: str = ""
    ctx_used: int = 0
    ctx_window: int = 0
    cost: float = 0.0
    turns: int = 0
    activity: list = field(default_factory=list)
    media: list = field(default_factory=list)
    last_provider: str = ""
    node: str = ""  # workspace node this chat is filed under ("" = Inbox)

    @staticmethod
    def new(provider: str, cwd: str) -> "Session":
        return Session(id="s" + uuid.uuid4().hex[:8], provider=provider, cwd=cwd)


_NOT_SGR = re.compile(r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?<>=]*[@-ln-~]|[()][A-Z0-9]|[=>78])")


def clean_output(raw: str) -> str:
    """Terminal output -> plain lines with colours: resolve carriage returns, drop cursor movement."""
    lines = []
    for line in _NOT_SGR.sub("", raw.replace("\r\n", "\n")).split("\n"):
        lines.append(line.rstrip("\r").rsplit("\r", 1)[-1])
    return "\n".join(lines[-3000:]).rstrip()


def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except Exception:
        return {}


def save_state(app: "AitermApp") -> None:
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        data = {
            "active": app.active_id,
            "prefs": app.prefs,
            "collapsed": sorted(app.collapsed),
            "sessions": [asdict(v.session) | {"history": v.session.history[-60:], "activity": [],
                                              "media": []} for v in app.views.values()],
        }
        STATE_FILE.write_text(json.dumps(data))
    except Exception:
        pass


# --------------------------------------------------------------- widgets -----------
# the Hamiltonian operator, slanted as on the desktop app's icon
HAMILTONIAN = [
    ("          ▄███▄       ", "#e98a63"),
    ("         ▀▀   ▀▀      ", "#e3835d"),
    ("                      ", ""),
    ("    ▀███████▀ ▀███████", "#d97450"),
    ("      ▄██▀      ▄██▀  ", "#d06c49"),
    ("      ███       ███   ", "#c65f41"),
    ("     █████████████    ", "#bc583c"),
    ("    ▄██▀      ▄██     ", "#b25036"),
    ("    ██▀      ▄██▀     ", "#a84931"),
    ("████████  ████████    ", "#9e422c"),
]


class Logo(Static):
    """The corner Ĥ. Override with ~/.config/aiterm/logo.png (or logo.txt)."""

    def on_mount(self) -> None:
        self.update(self._build())

    def _build(self):
        png, txt = CONFIG_DIR / "logo.png", CONFIG_DIR / "logo.txt"
        try:
            if png.exists():
                return media.halfblock(PILImage.open(png), width=22)
            if txt.exists():
                return Text.from_ansi(txt.read_text())
        except Exception:
            pass
        t = Text(justify="center")
        for line, color in HAMILTONIAN:
            t.append(line + "\n", style=color)
        t.append("h a r n e s s e r", style="bold #8a8a8a")
        return t


def fit_cells(px_w: int, px_h: int, max_cols: int, max_rows: int, upscale: bool = False) -> tuple[int, int]:
    """Terminal-cell size for an image of px_w x px_h, preserving aspect and the terminal's cell shape."""
    try:
        from textual_image._terminal import get_cell_size
        cw, ch = get_cell_size()
    except Exception:
        cw, ch = 10, 20
    cols, rows = px_w / max(cw, 1), px_h / max(ch, 1)
    scale = min(max_cols / cols, max_rows / rows)
    if not upscale:
        scale = min(scale, 1.0)
    return max(2, round(cols * scale)), max(1, round(rows * scale))


def avail_cols(widget) -> int:
    try:
        return max(20, widget.app.size.width - 32 - 36 - 8)
    except Exception:
        return 80


def size_image(widget, img, max_rows: int = 24, upscale: bool = False) -> None:
    """Give an Image widget an explicit cell size so it never stretches to the full row."""
    try:
        pw, ph = img.size if hasattr(img, "size") else PILImage.open(img).size
        cols, rows = fit_cells(pw, ph, min(avail_cols(widget), 100), max_rows, upscale)
        widget.styles.width, widget.styles.height = cols, rows
    except Exception:
        pass


class MediaFrame(Vertical):
    """An image with an optional caption."""

    def __init__(self, source, caption: str = ""):
        super().__init__()
        self.source, self.caption = source, caption

    def compose(self) -> ComposeResult:
        if TImage is None:
            yield Static(f"[image: {self.caption}]", classes="caption")
            return
        img = TImage(self.source, classes="media")
        size_image(img, self.source)
        yield img
        if self.caption:
            yield Static(self.caption, classes="caption")


class MathBlock(Vertical):
    def __init__(self, tex: str):
        super().__init__()
        self.tex = tex

    async def on_mount(self) -> None:
        paths = await media.render_math(self.tex) if TImage else []
        if paths:
            for p in paths:
                img = TImage(p, classes="media")
                size_image(img, p, max_rows=8)
                await self.mount(img)
        else:
            await self.mount(Static(Text(media.tex_to_unicode(self.tex), style="italic #cfd8ff")))


class VideoPlayer(Vertical):
    """Plays a video by decoding frames with ffmpeg. Click to pause/resume/replay."""

    def __init__(self, path: Path):
        super().__init__()
        self.path = path
        self.paused = False
        self.ended = False
        self._worker = None

    def compose(self) -> ComposeResult:
        if TImage is not None:
            yield TImage(classes="media")
        yield Static(f"▶ {self.path.name}  (click to pause)", classes="caption")

    def on_mount(self) -> None:
        self._start()

    def _start(self) -> None:
        self.ended = False
        self._worker = self.run_worker(self._play(), exclusive=True)

    async def _play(self) -> None:
        cap = self.query_one(".caption", Static)
        fps = 12
        n = 0
        try:
            async for frame in media.video_frames(self.path, width=480, fps=fps):
                while self.paused:
                    await asyncio.sleep(0.1)
                if TImage is not None:
                    w = self.query_one(TImage)
                    if n == 0:
                        size_image(w, frame, max_rows=22, upscale=True)
                    w.image = frame
                n += 1
                await asyncio.sleep(1 / fps)
        except Exception as e:  # pragma: no cover
            cap.update(f"video error: {e}")
            return
        self.ended = True
        cap.update(f"⏹ {self.path.name} — {n} frames, click to replay" if n else
                   f"could not decode {self.path.name} (is ffmpeg installed?)")

    def on_click(self) -> None:
        cap = self.query_one(".caption", Static)
        if self.ended:
            cap.update(f"▶ {self.path.name}  (click to pause)")
            self._start()
        else:
            self.paused = not self.paused
            cap.update(f"{'⏸' if self.paused else '▶'} {self.path.name}  (click to {'resume' if self.paused else 'pause'})")


class PromptInput(TextArea):
    """Multi-line, soft-wrapping prompt. Enter sends, shift+enter (or ctrl+j) adds a newline."""

    MAX_ROWS = 8

    class Submitted(Message):
        def __init__(self, value: str) -> None:
            super().__init__()
            self.value = value

    class VimChanged(Message):
        pass

    class ImagePaste(Message):
        """Ask the session to attach images: explicit paths, or [] = read the system clipboard."""

        def __init__(self, paths: list) -> None:
            super().__init__()
            self.paths = paths

    async def _on_paste(self, event: events.Paste) -> None:
        text = event.text.strip()
        if not text:  # terminals send an empty paste when the clipboard holds only an image
            event.stop()
            event.prevent_default()
            self.post_message(self.ImagePaste([]))
            return
        paths = parse_image_paths(text)
        if paths:
            event.stop()
            event.prevent_default()
            self.post_message(self.ImagePaste(paths))
            return
        await super()._on_paste(event)

    def __init__(self, **kw):
        super().__init__(soft_wrap=True, show_line_numbers=False, tab_behavior="focus",
                         highlight_cursor_line=False, **kw)
        self.hist: list[str] = []
        self.pos = 0

    # Input-compatible helpers
    @property
    def value(self) -> str:
        return self.text

    @value.setter
    def value(self, v: str) -> None:
        self.text = v
        self.move_cursor(self.document.end)
        self.fit_height()

    def fit_height(self) -> None:
        try:
            rows = self.wrapped_document.height
        except Exception:
            rows = self.text.count("\n") + 1
        self.styles.height = min(max(rows, 1), self.MAX_ROWS)

    def on_text_area_changed(self, ev: TextArea.Changed) -> None:
        self.fit_height()

    def on_resize(self, ev: events.Resize) -> None:
        self.fit_height()  # re-wrap when the pane width changes

    def remember(self, line: str) -> None:
        if line and (not self.hist or self.hist[-1] != line):
            self.hist.append(line)
        self.pos = len(self.hist)

    def _hist(self, d: int) -> None:
        if not self.hist:
            return
        self.pos = max(0, min(len(self.hist), self.pos + d))
        self.value = self.hist[self.pos] if self.pos < len(self.hist) else ""

    def _complete(self) -> bool:
        t = self.text
        if t.startswith("/") and " " not in t and "\n" not in t:
            hits = [c for c in COMMANDS if c.startswith(t.lower())]
            if hits:
                self.value = hits[0] if len(hits) == 1 else os.path.commonprefix(hits)
                return True
        return False

    class PaletteChoose(Message):
        def __init__(self, option_id: str, via: str) -> None:
            super().__init__()
            self.option_id, self.via = option_id, via

    palette = None  # CommandPalette, set by the SessionView
    vim = None      # vimmod.Vim when vim keys are on

    async def _on_key(self, event: events.Key) -> None:
        key = event.key
        pal = self.palette
        if pal is not None and pal.display and pal.option_count:
            if key in ("up", "down"):
                event.stop()
                event.prevent_default()
                pal.action_cursor_up() if key == "up" else pal.action_cursor_down()
                return
            if key in ("tab", "enter"):
                opt = pal.highlighted_option
                if opt is not None and not (key == "enter" and self.text.strip().lower() == str(opt.id)):
                    event.stop()
                    event.prevent_default()
                    self.post_message(self.PaletteChoose(str(opt.id), key))
                    return
            elif key == "escape":
                pal.display = False
        if self.vim is not None and key not in ("shift+enter", "ctrl+j", "ctrl+v", "super+v", "cmd+v"):
            if self.vim.mode != "insert" or key != "enter":
                before = self.vim.mode
                if self.vim.handle(key, event.character):
                    event.stop()
                    event.prevent_default()
                    if before != self.vim.mode or self.vim.pending:
                        self.post_message(self.VimChanged())
                    return
        if key in ("shift+enter", "ctrl+j"):
            event.stop()
            event.prevent_default()
            self.insert("\n")
        elif key == "enter":
            event.stop()
            event.prevent_default()
            self.post_message(self.Submitted(self.text))
        elif key in ("ctrl+v", "super+v", "cmd+v"):  # cmd+v arrives as ctrl+v via the Ghostty keybind
            event.stop()
            event.prevent_default()
            self.post_message(self.ImagePaste([]))
        elif key in ("ctrl+underscore", "super+a", "cmd+a"):  # cmd+a arrives as \x1f via the Ghostty keybind
            event.stop()
            event.prevent_default()
            self.action_select_all()
        elif key == "backspace" and not self.text:
            self.post_message(self.ImagePaste(["__pop__"]))  # backspace on empty box drops last image
            await super()._on_key(event)
        elif key == "tab" and self._complete():
            event.stop()
            event.prevent_default()
        elif key == "up" and self.cursor_location[0] == 0 and self.cursor_location[1] <= self._first_row_width():
            event.stop()
            event.prevent_default()
            self._hist(-1)
        elif key == "down" and self.cursor_location[0] >= self.document.line_count - 1:
            event.stop()
            event.prevent_default()
            self._hist(1)
        else:
            await super()._on_key(event)

    def _first_row_width(self) -> int:
        # cursor is on the first *visual* row when its column is within the first wrapped segment
        try:
            return len(self.wrapped_document.get_sections(0)[0])
        except Exception:
            return len(self.document.get_line(0))


IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff", ".heic"}


def parse_image_paths(text: str) -> list:
    """Pasted/dropped text -> image file paths, or [] unless *every* line is an existing image."""
    out = []
    for line in text.splitlines():
        s = line.strip().strip("'\"")
        if s.startswith("file://"):
            from urllib.parse import unquote
            s = unquote(s[7:])
        s = s.replace("\\ ", " ")
        p = Path(os.path.expanduser(s))
        if not (p.suffix.lower() in IMAGE_EXT and p.is_file()):
            return []
        out.append(p)
    return out


async def clipboard_image(dest: Path) -> bool:
    """Save the macOS clipboard image (if any) to dest as PNG."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = await asyncio.create_subprocess_exec(
        "osascript",
        "-e", f'set f to open for access POSIX file "{dest}" with write permission',
        "-e", "set eof f to 0",
        "-e", "write (the clipboard as «class PNGf») to f",
        "-e", "close access f",
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    await proc.wait()
    ok = proc.returncode == 0 and dest.exists() and dest.stat().st_size > 0
    if not ok:
        dest.unlink(missing_ok=True)
    return ok


async def clipboard_text() -> str:
    try:
        proc = await asyncio.create_subprocess_exec(
            "pbpaste", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await proc.communicate()
        return out.decode("utf-8", "replace")
    except Exception:
        return ""


class IconButton(Static):
    """Clickable label (the + / model / send controls in the input bar)."""

    class Pressed(Message):
        def __init__(self, button: "IconButton") -> None:
            super().__init__()
            self.button = button

    def on_click(self, event: events.Click) -> None:
        if event.button == 1:
            event.stop()
            self.post_message(self.Pressed(self))


class CommandPalette(OptionList):
    """Slash-command (and saved-prompt) picker shown above the input while typing '/'."""


class Attachment(Vertical):
    """Thumbnail card for a pasted image: real pixels (so text is legible), click = full preview, ✕ = remove."""

    class Remove(Message):
        def __init__(self, path: Path) -> None:
            super().__init__()
            self.path = path

    class Preview(Message):
        def __init__(self, path: Path) -> None:
            super().__init__()
            self.path = path

    def __init__(self, path: Path):
        super().__init__(classes="attachment")
        self.path = path

    def compose(self) -> ComposeResult:
        if TImage is not None:
            img = TImage(str(self.path), classes="thumb")
            try:
                pw, ph = PILImage.open(self.path).size
                cols, rows = fit_cells(pw, ph, 22, 6, upscale=True)
                cols, rows = max(6, min(cols, 22)), max(2, min(rows, 6))
            except Exception:
                cols, rows = 16, 5
            img.styles.width, img.styles.height = cols, rows
            self.styles.width = cols + 2          # border + image: a fixed card, so several fit side by side
            yield img
        else:
            try:
                yield Static(media.halfblock(PILImage.open(self.path), width=24))
            except Exception:
                yield Static("[image]")
        with Horizontal(classes="att-bar"):
            yield Static(self.path.name[:12], classes="att-name")
            yield Static("✕", classes="att-x")

    def on_click(self, event: events.Click) -> None:
        if event.button != 1:
            return
        event.stop()
        if event.widget is not None and event.widget.has_class("att-x"):
            self.post_message(self.Remove(self.path))
        else:
            self.post_message(self.Preview(self.path))


# ---- thinking animation -------------------------------------------------------------
SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
WAVE = " ▁▂▃▄▅▆▇█▇▆▅▄▃▂▁"


def _hex(r: float, g: float, b: float) -> str:
    return "#%02x%02x%02x" % (int(r * 255), int(g * 255), int(b * 255))


FACES = [r"(◕ᴗ◕)", r"(◕ᴗ◕)♡", r"\(◕ᴗ◕)/", r"(◕ᴗ◕)♡", r"~(◕ᴗ◕)~", r"(-ᴗ-)", r"(◕ᴗ◕)✧", r"♪(◕ᴗ◕)♪"]


def _shimmer(t: Text, label: str, tick: int, base: tuple) -> None:
    sweep = (tick * 0.8) % (len(label) + 10) - 4
    for i, ch in enumerate(label):
        glow = max(0.0, 1.0 - abs(i - sweep) / 4.0)
        t.append(ch, style=_hex(base[0] + (1 - base[0]) * glow, base[1] + (1 - base[1]) * glow, base[2] + (1 - base[2]) * glow))


def brain_frame(tick: int, label: str, secs: int, style: str = "kawaii", hint: str = "esc to interrupt") -> Text:
    """Thinking indicator: kawaii buddy / equaliser wave / minimal dots, a shimmering label, the clock."""
    t = Text()
    label = label[:48]
    if style == "wave":
        t.append("✦ ", style="bold #b794ff")
        n = 14
        for i in range(n):
            h = 0.5 + 0.5 * math.sin(tick * 0.35 - i * 0.55)
            h2 = 0.5 + 0.5 * math.sin(tick * 0.21 + i * 0.9)
            level = min(8, int(1 + 7 * (0.65 * h + 0.35 * h2)))
            mix = i / (n - 1)
            t.append(" ▁▂▃▄▅▆▇█"[level], style=_hex(0.55 - 0.25 * mix + 0.2 * h, 0.35 + 0.2 * mix, 0.95))
        t.append("  ")
        _shimmer(t, label, tick, (0.58, 0.46, 0.92))
    elif style == "dots":
        t.append(SPIN[tick % len(SPIN)] + " ", style="bold #b794ff")
        _shimmer(t, label, tick, (0.58, 0.46, 0.92))
    else:
        spark = "✧･ﾟ: *✧･ﾟ:* "
        off = (tick // 2) % len(spark)
        for i, ch in enumerate((spark[off:] + spark[:off])[:6]):
            k = i / 5
            t.append(ch, style=_hex(0.95 - 0.35 * k, 0.60 + 0.15 * k, 0.85 + 0.1 * k))
        f = (tick // 5) % len(FACES)
        if tick % 31 in (0, 1):
            f = 5  # blink
        hue = 0.5 + 0.5 * math.sin(tick * 0.2)
        t.append(" " + FACES[f], style="bold " + _hex(1.0, 0.62 + 0.2 * hue, 0.82 + 0.1 * hue))
        t.append("  ")
        _shimmer(t, label, tick, (0.75, 0.55, 0.88))
    t.append(f"   {secs}s", style="#8a7a90")
    t.append(f"  ·  {hint}", style="#55505c")
    return t


def effort_color(effort: str, tick: int) -> Optional[str]:
    """Border colour for the prompt: rainbow on max, flashing purple on xhigh, else None."""
    if effort == "max":
        return _hex(*colorsys.hsv_to_rgb((tick * 0.025) % 1.0, 0.65, 1.0))
    if effort == "xhigh":
        p = 0.5 + 0.5 * math.sin(tick * 0.5)
        return _hex(0.25 + 0.45 * p, 0.10 + 0.25 * p, 0.55 + 0.45 * p)
    return None


# ----------------------------------------------------------- session view -----------
class SessionView(Vertical):
    def __init__(self, session: Session):
        super().__init__(id="v-" + session.id)
        self.session = session
        self.found: list = []  # chats listed by /import
        self.queued: list = []  # (line, images) sent while a reply was running
        self.busy = False
        self.t0 = 0.0
        self._tick = 0
        self.attached: list[Path] = []
        self.phase = "thinking…"
        self._md: Optional[Markdown] = None
        self._stream = None
        self._text = ""
        self._last_flush = 0.0
        self._worker = None
        self._proc_fd = 0  # pty of a running `!` command: typed lines go to it

    # -- layout ---------------------------------------------------------------------
    def compose(self) -> ComposeResult:
        yield VerticalScroll(classes="log")
        yield Static("", classes="thinking")
        yield CommandPalette(classes="palette")
        yield Static("", classes="limits")
        with Vertical(classes="inputbox"):
            yield Horizontal(classes="attachments")
            yield PromptInput(placeholder=self._placeholder(), classes="prompt")
            with Horizontal(classes="inputbar"):
                yield IconButton("+", name="plus", classes="plus")
                yield IconButton("", name="model", classes="status")
                yield IconButton("↑", name="send", classes="send")

    @property
    def log_(self) -> VerticalScroll:
        return self.query_one(".log", VerticalScroll)

    @property
    def prompt(self) -> PromptInput:
        return self.query_one(".prompt", PromptInput)

    def _placeholder(self) -> str:
        return tr(self.app.cfg["language"], "placeholder")

    async def on_mount(self) -> None:
        self.set_interval(1.0, self.refresh_status)
        self.set_interval(0.1, self.animate)
        self.set_interval(4.0, self.update_limits)
        self.update_limits()
        self.query_one(".thinking", Static).display = False
        self.query_one(".attachments").display = False
        self.prompt.palette = self.query_one(".palette", CommandPalette)
        self.setup_vim()
        self.refresh_status()
        for role, text, *_ in self.session.history[-30:]:
            if role == "user":
                await self.add(Static(Text("› " + text), classes="user-msg"), scroll=False)
            else:
                await self.render_text(text, scroll=False)
        self.log_.scroll_end(animate=False)

    # -- animation ------------------------------------------------------------------
    def update_limits(self) -> None:
        """Two depleting bars (session + weekly) for the provider/model this chat is using."""
        box = self.query_one(".limits", Static)
        cfg = self.app.cfg
        box.display = bool(cfg["show_limits"]) and self.session.provider in CLOUD_PAIR  # only these report limits
        if not box.display:
            return
        s = self.session
        model = s.models.get(s.provider) or PROVIDERS[s.provider].default_model or ""
        live = (self.app.rate.get(s.provider) or {}).get("unifiedWindows") if s.provider == "claude" else None
        box.update(limits.render_bars(limits.windows_for(s.provider, model, live or None), 22, cfg["language"]))

    def animate(self) -> None:
        if not self.display:
            return
        self._tick += 1
        cfg = self.app.cfg
        lang = cfg["language"]
        th = self.query_one(".thinking", Static)
        if self.busy:
            th.display = True
            label = {"thinking…": tr(lang, "thinking"), "writing…": tr(lang, "writing")}.get(self.phase, self.phase)
            th.update(brain_frame(self._tick, label, int(time.time() - self.t0), cfg["thinking"], tr(lang, "interrupt")))
        elif th.display:
            th.display = False
        box = self.query_one(".inputbox")
        shellish = self.prompt.text.startswith("!") or bool(self._proc_fd)
        box.set_class(shellish, "-shell")
        col = None if shellish else effort_color(self.session.effort, self._tick)
        if col:
            box.styles.border = ("round", col)
            if cfg["animate_input"]:  # the whole box breathes in the effort colour, not just its edge
                k = 0.06 + 0.09 * (0.5 + 0.5 * math.sin(self._tick * 0.25))
                box.styles.background = Color.parse(cfg.colors["input"]).blend(Color.parse(col), k)
            else:
                box.styles.clear_rule("background")
        else:
            box.styles.clear_rule("border")
            box.styles.clear_rule("background")
        send = self.query_one(".send", IconButton)
        send.update("■" if self.busy else "↑")
        send.set_class(self.busy, "-busy")

    # -- helpers --------------------------------------------------------------------
    async def add(self, w, scroll: bool = True):
        await self.log_.mount(w)
        if scroll:
            self.log_.scroll_end(animate=False)
        return w

    async def note(self, text: str, kind: str = "info"):
        await self.add(Static(Text(text), classes=f"{kind}-note"))

    def refresh_status(self) -> None:
        s = self.session
        prov = PROVIDERS[s.provider]
        model = s.models.get(s.provider) or prov.default_model or "default"
        parts = [f"{prov.label} · {model}" + (f" · {s.effort}" if s.effort else "")]
        if self.prompt.vim is not None:
            parts.insert(0, f"-- {self.prompt.vim.mode.upper()} --")
        if self.app.prefs.get("yolo"):
            parts.append("YOLO")
        if not self.app.prefs.get("auto", True):
            parts.append("auto off")
        left = "  ·  ".join(parts)
        if self.busy:
            left += f"   ·  {tr(self.app.cfg['language'], 'working')} {int(time.time() - self.t0)}s"
        self.query_one(".status", Static).update(Text(left + "  ▾", style="#9a9a9a"))
        self.prompt.placeholder = self._placeholder()

    # -- panes / vim ------------------------------------------------------------------
    def on_descendant_focus(self, ev: events.DescendantFocus) -> None:
        self.app.pane_focused(self.session.id)

    def setup_vim(self) -> None:
        p = self.prompt
        if not self.app.cfg["vim"]:
            p.vim = None
            return
        if p.vim is None:
            p.vim = vimmod.Vim(p, self.app.vim_maps, self._vim_command, self._vim_pane,
                               lambda: p.post_message(PromptInput.Submitted(p.text)), p._hist)
        p.vim.maps = self.app.vim_maps

    def _vim_command(self, text: str) -> None:
        self.run_worker(self.command("/" + text.strip()), exclusive=False)

    def _vim_pane(self, k: str) -> None:
        cmd = {"v": "/split", "s": "/split", "t": "/term", "q": "/q", "c": "/q", "o": "/unsplit"}.get(k)
        if cmd:
            self._vim_command(cmd[1:])
        elif k in ("h", "l", "w", "<c-w>"):
            self.app.action_pane(-1 if k == "h" else 1)

    def on_prompt_input_vim_changed(self, ev: PromptInput.VimChanged) -> None:
        ev.stop()
        self.refresh_status()

    # -- slash palette ----------------------------------------------------------------
    def on_text_area_changed(self, ev: TextArea.Changed) -> None:
        self.update_palette()

    def update_palette(self) -> None:
        pal = self.query_one(".palette", CommandPalette)
        t = self.prompt.text
        opts: list[Option] = []
        if t.startswith("/p ") and "\n" not in t:
            q = t[3:].strip().lower()
            for name, body in self.app.cfg.snippet_map().items():
                if q in name.lower():
                    opts.append(Option(Text.assemble((f"{name}", "bold"), ("  " + " ".join(body.split())[:70], "#6b6b6b")),
                                       id="snip:" + name))
        elif t.startswith("/") and " " not in t and "\n" not in t:
            for c in COMMANDS:
                if c.startswith(t.lower()):
                    usage, desc = COMMAND_HELP[c]
                    opts.append(Option(Text.assemble((c, "bold"), ((" " + usage) if usage else "", "#8a8a8a"),
                                                     ("   " + desc, "#6b6b6b")), id=c))
        pal.clear_options()
        if opts:
            pal.add_options(opts)
            pal.highlighted = 0
        pal.display = bool(opts)

    async def on_prompt_input_palette_choose(self, ev: PromptInput.PaletteChoose) -> None:
        ev.stop()
        await self.palette_choose(ev.option_id)

    async def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        if isinstance(ev.option_list, CommandPalette):
            ev.stop()
            await self.palette_choose(str(ev.option_id))

    async def palette_choose(self, oid: str) -> None:
        pal = self.query_one(".palette", CommandPalette)
        if oid.startswith("snip:"):
            body = self.app.cfg.snippet_map().get(oid[5:], "")
            self.prompt.value = body
        else:
            usage = COMMAND_HELP.get(oid, ("", ""))[0]
            if usage:
                self.prompt.value = oid + " "
            else:  # no arguments: just run it
                self.prompt.value = ""
                pal.display = False
                self.prompt.remember(oid)
                await self.command(oid)
        pal.display = False
        self.prompt.focus()

    # -- input-bar buttons --------------------------------------------------------------
    async def on_icon_button_pressed(self, ev: IconButton.Pressed) -> None:
        ev.stop()
        name = ev.button.name
        r = ev.button.region
        if name == "send":
            if self.busy:
                self.interrupt()
            else:
                self.prompt.post_message(PromptInput.Submitted(self.prompt.text))
        elif name == "plus":
            items = [("Paste image", "in-image", "ctrl+v"), ("Attach image file…", "attach-file"),
                     ("Saved prompts…", "snippets"), None, ("Settings…", "settings")]
            self.app.screen.mount(ContextMenu(items, ("input", self.session.id), r.x, max(0, r.y - len(items) - 2)))
        elif name == "model":
            await self.app.open_model_menu(self, r.x, r.y)

    def on_attachment_preview(self, ev: Attachment.Preview) -> None:
        ev.stop()
        self.app.push_screen(ImagePreview(ev.path))

    # -- input ----------------------------------------------------------------------
    async def refresh_attachments(self) -> None:
        box = self.query_one(".attachments")
        await box.remove_children()
        for p in self.attached:
            await box.mount(Attachment(p))
        box.display = bool(self.attached)

    async def on_prompt_input_image_paste(self, ev: PromptInput.ImagePaste) -> None:
        ev.stop()
        if ev.paths == ["__pop__"]:
            if self.attached:
                self.attached.pop()
                await self.refresh_attachments()
            return
        paths = list(ev.paths)
        if not paths:
            dest = CONFIG_DIR / "paste" / f"paste-{int(time.time() * 1000)}.png"
            if await clipboard_image(dest):
                paths = [dest]
            else:  # no image on the clipboard: behave like a normal text paste
                text = await clipboard_text()
                paths = parse_image_paths(text.strip()) if text.strip() else []
                if not paths:
                    if text:
                        self.prompt.insert(text)
                    return
        self.attached.extend(p for p in paths if p not in self.attached)
        await self.refresh_attachments()

    async def on_attachment_remove(self, ev: Attachment.Remove) -> None:
        ev.stop()
        self.attached = [p for p in self.attached if p != ev.path]
        await self.refresh_attachments()

    async def on_prompt_input_submitted(self, ev: PromptInput.Submitted) -> None:
        ev.stop()
        line = ev.value.strip()
        self.prompt.value = ""
        if self._proc_fd:  # a `!` command is running: this line is its input (not saved in history)
            try:
                if not termios.tcgetattr(self._proc_fd)[3] & termios.ECHO:
                    await self.note("that looks like a password prompt — press esc, then run it with !!cmd instead", "warn")
                    return
                os.write(self._proc_fd, (ev.value + "\n").encode())
            except (OSError, termios.error):
                pass
            return
        if not line and not self.attached:
            return
        if not line:
            line = "Describe this image." if len(self.attached) == 1 else "Describe these images."
        self.prompt.remember(line)
        command = line.startswith("/") and not line.startswith("//")
        if self.busy:
            if command or line.startswith("!!"):
                await self.note("Still working — press esc to interrupt first.", "warn")
                self.prompt.value = line
                return
            images, self.attached = self.attached, []
            await self.refresh_attachments()
            self.queued.append((line, images))
            await self.note(f"queued ({len(self.queued)}): {line[:70]}")
            return
        if command:
            await self.command(line)
        elif line.startswith("!!"):
            await self.run_foreground(line[2:].strip())
        elif line.startswith("!") or self.session.mode == "shell":
            cmd = line[1:].strip() if line.startswith("!") else line
            self._worker = self.run_worker(self.shell(cmd), exclusive=True)
        else:
            images, self.attached = self.attached, []
            await self.refresh_attachments()
            self._worker = self.run_worker(self.chat_turn(line, images), exclusive=True)

    def interrupt(self) -> None:
        if self._worker and self.busy:
            if self.queued:  # nothing queued runs after a stop: it goes back to the box to be looked at
                self.prompt.value = "\n".join(line for line, _ in self.queued)
                self.attached += [p for _, images in self.queued for p in images]
                self.queued = []
                self.run_worker(self.refresh_attachments(), exclusive=False)
            self._worker.cancel()

    async def run_queued(self) -> None:
        if self.busy or not self.queued:
            return
        line, images = self.queued.pop(0)
        if line.startswith("!") and not line.startswith("//"):
            self._worker = self.run_worker(self.shell(line[1:].strip()), exclusive=True)
        else:
            self._worker = self.run_worker(self.chat_turn(line, images), exclusive=True)

    # -- slash commands -------------------------------------------------------------
    async def command(self, line: str) -> None:
        s, app = self.session, self.app
        cmd, _, arg = line.partition(" ")
        arg = arg.strip()
        if cmd == "/help":
            await self.add(Markdown(HELP))
        elif cmd == "/import":
            await self.import_chats(arg)
        elif cmd == "/pull":
            if not arg:
                have = await asyncio.to_thread(PROVIDERS["ollama"].installed_models)
                await self.note("on this computer: " + (", ".join(have) or "nothing yet") +
                                "\n/pull <name>, for example gemma4:e4b · qwen3:8b · deepseek-r1:8b · llama3.2:3b")
            elif not re.fullmatch(r"[\w./:-]{1,200}", arg) or arg.startswith("-"):
                await self.note(f"“{arg}” is not a model name", "err")
            elif not shutil.which("ollama"):
                await self.note("Ollama isn't installed — get it from https://ollama.com/download", "err")
            else:
                self._worker = self.run_worker(self.shell(f"ollama pull {shlex.quote(arg)}"), exclusive=True)
        elif cmd == "/quit":
            app.exit()
        elif cmd in ("/split", "/vsplit"):
            await app.split_chat(arg)
        elif cmd == "/term":
            await app.split_term()
        elif cmd == "/unsplit":
            app.unsplit(s.id)
        elif cmd == "/q":
            if len(app.panes) > 1:
                app.close_pane()
            else:
                await app.action_quit()
        elif cmd == "/vim":
            await self.vim_command(arg.lower())
        elif cmd == "/new":
            node_id = None
            if arg:
                try:
                    node_id = app.ws.resolve(arg)["id"]
                except ValueError as e:
                    await self.note(str(e), "err")
                    return
                if app.chat_home_error(node_id):
                    await self.note(app.chat_home_error(node_id), "warn")
                    return
            await app.new_session(mode=s.mode, node_id=node_id)
        elif cmd == "/close":
            await app.close_session(s.id)
        elif cmd == "/rename":
            if arg:
                s.title = arg
                app.refresh_sidebar()
                await self.note(f"renamed → {arg}")
            else:
                await self.note(f"this chat is called “{s.title}” — /rename <new title>", "warn")
        elif cmd == "/clear":
            await self.log_.remove_children()
            s.history.clear()
            s.native.clear()
            s.ctx_used = 0
            app.refresh_context()
            await self.note("cleared — memory of earlier turns in this chat reset (transcript is still saved)")
        elif cmd in ("/shell", "/chat"):
            s.mode = cmd[1:]
            app.refresh_sidebar()
            self.refresh_status()
            await self.note("mode → shell: lines you type now run as real commands (/chat to talk to the AI again)"
                            if s.mode == "shell" else "mode → chat: lines you type now go to the AI (/shell for commands)")
        elif cmd == "/cd":
            await self.change_dir(arg or "~")
        elif cmd == "/provider":
            await self.pick_provider(arg)
        elif cmd in ("/model", "/models"):
            await self.pick_model(arg)
        elif cmd == "/effort":
            if not arg:
                app.open_effort(self)
                return
            elif arg.lower() in EFFORTS:
                s.effort = arg.lower()
                extra = {"xhigh": " (the input box flashes purple)", "max": " (the input box goes rainbow)"}
                await self.note(f"effort → {s.effort}{extra.get(s.effort, '')}")
            elif arg.lower() in ("off", "default", "none"):
                s.effort = ""
                await self.note("effort → default")
            else:
                await self.note(f"effort must be one of: {', '.join(EFFORTS)} or off", "warn")
            self.refresh_status()
            app.refresh_context()
        elif cmd in ("/auto", "/yolo"):
            key = cmd[1:]
            cur = app.prefs.get(key, key == "auto")
            app.prefs[key] = (arg.lower() in ("on", "true", "1", "yes")) if arg else not cur
            await self.note(f"{key} → {'on' if app.prefs[key] else 'off'}")
            self.refresh_status()
            app.refresh_context()
        elif cmd == "/settings":
            app.open_settings()
        elif cmd == "/tracker":
            app.open_tracker()
        elif cmd == "/copy":
            if arg == "all":
                txt = "\n\n".join(f"{'You' if r == 'user' else 'Assistant'}: {x}" for r, x, *_ in s.history)
            else:
                txt = next((x for r, x, *_ in reversed(s.history) if r == "assistant"), "")
            if txt:
                app.copy_text(txt)
                await self.note("copied " + ("the whole chat" if arg == "all" else "the last reply"))
            else:
                await self.note("nothing to copy yet", "warn")
        elif cmd == "/export":
            slug = re.sub(r"[^\w-]+", "-", s.title.lower()).strip("-") or "chat"
            dest = Path(os.path.expanduser(arg)) if arg else Path(s.cwd) / f"{slug}.md"
            if dest.is_dir():
                dest = dest / f"{slug}.md"
            body = f"# {s.title}\n\n" + "\n\n".join(
                (f"**You**\n\n{x}" if r == "user" else f"**{PROVIDERS.get(rest[0] if rest else s.provider, PROVIDERS[s.provider]).label}**\n\n{x}")
                for r, x, *rest in s.history)
            try:
                dest.write_text(body + "\n")
                await self.note(f"saved → {dest}")
            except OSError as e:
                await self.note(f"couldn't write {dest}: {e}", "err")
        elif cmd == "/retry":
            last = next((x for r, x, *_ in reversed(s.history) if r == "user"), "")
            if not last:
                await self.note("nothing to retry yet", "warn")
            else:
                self._worker = self.run_worker(self.chat_turn(last), exclusive=True)
        elif cmd == "/search":
            q = arg.lower()
            if not q:
                await self.note("usage: /search <text>", "warn")
                return
            hits = []
            for vv in app.views.values():
                for r, x, *_ in vv.session.history:
                    i = x.lower().find(q)
                    if i >= 0:
                        hits.append(f"{vv.session.title[:24]:<24} {'you' if r == 'user' else 'ai '}  …{' '.join(x[max(0, i - 30):i + 60].split())}…")
                        break
            await self.note(("Matches for “%s”:\n" % arg + "\n".join(hits[:15])) if hits else f"no chat mentions “{arg}”")
        elif cmd == "/status":
            prov = PROVIDERS[s.provider]
            model = s.models.get(s.provider) or prov.default_model or "default"
            proj = app.memory.project_of(s)
            win = limits.windows_for(s.provider, model, (app.rate.get(s.provider) or {}).get("unifiedWindows") or None)
            lim = " · ".join(f"{w.label} {w.left * 100:.0f}% left" for w in win) or "limits unknown yet"
            await self.note(f"{prov.label} · {model} · effort {s.effort or 'default'}\n{lim}\n"
                            f"{s.turns} turns · cwd {s.cwd}\nproject: {proj['name'] if proj else '— (Inbox)'}"
                            f"\nyolo {'on' if app.prefs.get('yolo') else 'off'} · auto-switch {'on' if app.prefs.get('auto', True) else 'off'}")
        elif cmd == "/usage":
            if arg == "probe":
                await self.note("measuring Claude's limits with one tiny message…")
                async for e in PROVIDERS["claude"].stream("Reply with the single word ok.", model="claude-haiku-5-5", effort="",
                                                        session_id=None, cwd=s.cwd, yolo=False):
                    if e.kind == "ratelimit":
                        app.rate["claude"] = e.data
                        limits.save_live("claude", e.data.get("unifiedWindows") or {})
                    if e.kind in ("done", "error", "limit"):
                        break
            self.update_limits()
            for pk, prov in PROVIDERS.items():
                if not prov.available():
                    continue
                m = s.models.get(pk) or prov.default_model or ""
                lv = (app.rate.get(pk) or {}).get("unifiedWindows") if pk == "claude" else None
                w = limits.windows_for(pk, m, lv or None)
                await self.add(Static(Text(prov.label + "\n") + limits.render_bars(w, 22, app.cfg["language"]), classes="info-note"))
        elif cmd == "/theme":
            if arg.lower() in THEMES:
                app.cfg["theme"] = arg.lower()
                app.cfg.save()
                app.apply_settings()
                await self.note(f"theme → {arg.lower()}")
            else:
                await self.note("themes: " + ", ".join(THEMES) + f"   (now {app.cfg['theme']}) — /theme <name>")
        elif cmd == "/lang":
            if arg.lower() in LANGUAGES:
                app.cfg["language"] = arg.lower()
                app.cfg.save()
                app.apply_settings()
                self.refresh_status()
                await self.note(f"language → {LANGUAGES[arg.lower()]}")
            else:
                await self.note("languages: " + ", ".join(f"{k} {v}" for k, v in LANGUAGES.items()) + " — /lang <code>")
        elif cmd == "/keys":
            await self.note("\n".join(f"{app.cfg.key(a):<10} {lbl}" for a, (_, lbl) in KEYMAP.items()) +
                            "\nesc  interrupt / close   ·   change them in Settings ▸ Keybinds")
        elif cmd in ("/sidebar", "/context"):
            (app.action_toggle_sidebar if cmd == "/sidebar" else app.action_toggle_context)()
        elif cmd in ("/expand", "/collapse"):
            app.collapsed = set() if cmd == "/expand" else {n["id"] for n in app.ws.nodes.values() if app.ws.children(n["id"])} | {""}
            app.refresh_sidebar()
            save_state(app)
        elif cmd == "/ticket":
            proj = app.memory.project_of(s)
            prio = "med"
            if arg.startswith("!"):
                prio, arg = "high", arg.lstrip("! ").strip()
            try:
                t = app.memory.tracker.add(proj, arg, prio)
            except ValueError:
                await self.note("usage: /ticket <title>   (start with ! for high priority)", "warn")
            else:
                app.refresh_sidebar()
                app.refresh_context()
                await self.note(f"added {t.key} to {app.memory.tracker.title(proj)}: {t.title}")
        elif cmd == "/tickets":
            proj = app.memory.project_of(s)
            ts = app.memory.tracker.load(proj)
            sym = {"todo": "○", "doing": "◐", "done": "●"}
            lines = [f"{sym[t.status]} {t.key}  {t.title}" + ("" if t.prio == "med" else f"  ({t.prio})") for t in ts]
            await self.note(f"Tickets — {app.memory.tracker.title(proj)}" + ("\n" + "\n".join(lines) if lines else "\n(none yet — /ticket <title>)"))
        elif cmd == "/p":
            snips = app.cfg.snippet_map()
            if not arg:
                await self.note("Saved prompts: " + (", ".join(snips) or "none yet") + "   — /p <name> puts one in the box "
                                "(edit them in Settings ▸ Prompts)")
            else:
                hit = next((k for k in snips if k.lower() == arg.lower()), None) or \
                      next((k for k in snips if arg.lower() in k.lower()), None)
                if hit:
                    self.prompt.value = snips[hit]
                    self.prompt.focus()
                else:
                    await self.note(f"no saved prompt called “{arg}” — /p lists them", "warn")
        elif cmd == "/show":
            await self.show_path(arg)
        elif cmd == "/play":
            await self.show_path(arg, force="video")
        elif cmd == "/math":
            await self.add(MathBlock(arg))
        elif cmd in ("/mk", "/mv", "/rm", "/tree", "/remember", "/note", "/memory", "/scan", "/history", "/restore"):
            await self.tree_and_memory(cmd, arg)
        else:
            import difflib
            close = difflib.get_close_matches(cmd, COMMANDS, n=3, cutoff=0.5)
            await self.note(f"Unknown command {cmd}." + (f" Did you mean {', '.join(close)}?" if close else " Type / to see all commands."), "warn")
        save_state(app)

    async def tree_and_memory(self, cmd: str, arg: str) -> None:
        s, app = self.session, self.app
        ws, mem = app.ws, app.memory
        try:
            if cmd == "/mk":
                m = re.match(r"(\S+)\s+(.+)", arg)
                if not m:
                    await self.note("usage: /mk section|sub|project|folder <A/B/C> [--dir ~/path] [--desc text]", "warn")
                    return
                kind, rest = m.group(1), m.group(2)
                desc = ""
                dm = re.search(r"\s--desc\s+(.+)$", rest)
                if dm:
                    desc, rest = dm.group(1).strip(), rest[:dm.start()]
                dirm = re.search(r"\s--dir\s+(\S+)", rest)
                directory = ""
                if dirm:
                    directory, rest = dirm.group(1), rest[:dirm.start()] + rest[dirm.end():]
                node = ws.create(kind, rest.strip(), directory, desc)
                app.refresh_sidebar()
                await self.note(f"created {node['kind']}: {ws.breadcrumb(node['id'])}"
                                + ("  — use /mv to file this chat there, or select it and press n" if node["kind"] in ("project", "folder") else ""))
            elif cmd == "/mv":
                if not arg or arg.lower() == "inbox":
                    s.node = ""
                    await self.note("chat moved to Inbox")
                else:
                    node = ws.resolve(arg)
                    if app.chat_home_error(node["id"]):
                        await self.note(app.chat_home_error(node["id"]), "warn")
                        return
                    s.node = node["id"]
                    proj = ws.project_of(node["id"])
                    if proj and proj["path"]:
                        s.cwd = proj["path"]
                    await self.note(f"filed under {ws.breadcrumb(node['id'])}"
                                    + (f"  · cwd → {s.cwd}" if proj and proj["path"] else ""))
                app.refresh_sidebar()
                app.refresh_context()
            elif cmd == "/rm":
                if not arg:
                    await self.note("usage: /rm <A/B/C>   (removes the item and everything inside it; chats go to Inbox; no files are touched)", "warn")
                    return
                node = ws.resolve(arg)
                gone = ws.remove(node["id"])
                for v in app.views.values():
                    if v.session.node in gone:
                        v.session.node = ""
                app.refresh_sidebar()
                app.refresh_context()
                await self.note(f"removed {node['name']} ({len(gone)} item{'s' if len(gone) != 1 else ''}); chats moved to Inbox")
            elif cmd == "/tree":
                lines = ws.outline(mark=s.node) or ["(empty — try /mk section My Section)"]
                await self.add(Static(Text("\n".join(lines)), classes="info-note"))
            elif cmd == "/remember":
                if not arg:
                    await self.note(f"usage: /remember <fact about you>   (saved to {mem.facts})", "warn")
                    return
                mem.remember(arg)
                await self.note("remembered — Claude and Codex will both see this")
            elif cmd == "/note":
                proj = mem.project_of(s)
                if not proj:
                    await self.note("this chat isn't in a project — /mv it into one first", "warn")
                    return
                if not arg:
                    await self.note(f"usage: /note <note about {proj['name']}>", "warn")
                    return
                mem.remember(arg, proj)
                await self.note(f"noted on {proj['name']}")
            elif cmd == "/memory":
                st = mem.stats()
                await self.note(f"{st['facts']} facts · {st['projects']} projects · {st['chats']} chats remembered\n"
                                f"{mem.root}\nfacts.md · projects/ · chats/   (edit them freely)")
            elif cmd == "/history":
                ev = ws.log[-25:]
                lines = [f"{e['t']}  {ws.describe_event(e)}" for e in ev] or ["(nothing yet)"]
                await self.add(Static(Text("History (newest last)\n" + "\n".join(lines)), classes="info-note"))
            elif cmd == "/restore":
                if not arg:
                    lines = [f"{i}. {d['name']}  ({ws.LABEL.get(d['kind'], d['kind'])}, deleted {d['t']}"
                             + (f", was in {d['where']}" if d["where"] else "") + ")"
                             for i, d in enumerate(reversed(ws.deleted), 1)]
                    await self.note(("Deleted items — /restore <number or name>:\n" + "\n".join(lines))
                                    if lines else "Nothing has been deleted.")
                else:
                    node = ws.restore(arg)
                    app.refresh_sidebar()
                    await self.note(f"restored {ws.breadcrumb(node['id'])}")
            elif cmd == "/scan":
                n = ws.scan()
                app.refresh_sidebar()
                await self.note(f"found {n} new project{'s' if n != 1 else ''} in ~/Dev")
        except ValueError as e:
            await self.note(str(e), "err")

    async def import_chats(self, arg: str) -> None:
        app = self.app
        picked = re.fullmatch(r"(all|[\d ,-]+)", arg)
        if not picked:
            try:
                await self.note("reading…")
                if arg:
                    found = await asyncio.to_thread(importer.from_file, Path(os.path.expanduser(arg.strip("'\""))))
                else:
                    found = await asyncio.to_thread(importer.from_logs)
            except (OSError, ValueError, KeyError, zipfile.BadZipFile) as e:
                await self.note(f"couldn't read that: {e}", "err")
                return
            have = {v.session.id for v in app.views.values()} | {n for v in app.views.values() for n in v.session.native.values()}
            self.found = sorted((c for c in found if c["id"] not in have and c["session"] not in have),
                                key=lambda c: c["updated"], reverse=True)
            if not self.found:
                await self.note("nothing new to import")
                return
            rows = [f"{i:>3}  {c['title'][:32]:<32}  {c['source']} · {time.strftime('%d %b %y', time.localtime(c['updated']))}"
                    for i, c in enumerate(self.found[:30], 1)]
            more = f"\n     … and {len(self.found) - 30} older" if len(self.found) > 30 else ""
            await self.note("\n".join(rows) + more + "\n/import 1,3-5 brings those over · /import all")
            return
        numbers: set = set()
        for part in re.findall(r"\d+\s*-\s*\d+|\d+", arg):
            a, _, b = part.partition("-")
            numbers.update(range(int(a), min(int(b or a), len(self.found)) + 1))
        if arg == "all":
            numbers = set(range(1, len(self.found) + 1))
        chosen = [self.found[n - 1] for n in sorted(numbers) if 0 < n <= len(self.found)]
        if not chosen:
            await self.note("list them first with /import, then give the numbers", "warn")
            return
        # every open chat is a live tab here, so a whole archive at once would crawl
        for c in chosen[:30]:
            if c["id"] in app.views:
                continue
            own = {"ChatGPT": "codex", "Codex": "codex", "Gemini": "gemini"}.get(c["source"], "claude")
            prov = own if own in app.usable() else self.session.provider
            await app._mount_session(Session(
                id=c["id"], title=c["title"], provider=prov, cwd=c["cwd"] if os.path.isdir(c["cwd"]) else self.session.cwd,
                native={own: c["session"]} if c["session"] else {}, history=[[r, t, own] for r, t in c["turns"][-60:]]))
        save_state(app)
        left = len(chosen) - 30
        await self.note(f"imported {min(len(chosen), 30)} — they're in the sidebar" +
                        (f". {left} more were left out: run /import again for them" if left > 0 else ""))

    async def change_dir(self, arg: str) -> None:
        p = Path(os.path.expanduser(arg))
        if not p.is_absolute():
            p = Path(self.session.cwd) / p
        p = p.resolve()
        if p.is_dir():
            self.session.cwd = str(p)
            await self.note(f"cwd → {p}")
            self.app.refresh_context()
        else:
            await self.note(f"no such directory: {p}", "err")

    async def pick_provider(self, arg: str) -> None:
        s = self.session
        if not arg:
            lines = [f"{'●' if k == s.provider else '○'} {k:<12}{p.label}"
                     + ("" if p.available() else "  (not installed)") for k, p in PROVIDERS.items()]
            await self.note("Providers:\n" + "\n".join(lines) + "\nUse /provider <name>, or /model to pick a model", "info")
            return
        key = ALIASES.get(arg.lower(), arg.lower())
        if key not in PROVIDERS:
            await self.note(f"Unknown provider. Use one of: {', '.join(PROVIDERS)}.", "warn")
        elif not PROVIDERS[key].available():
            await self.note(f"`{PROVIDERS[key].binary}` is not installed / not on PATH.", "err")
        else:
            s.provider = key
            await self.note(f"provider → {PROVIDERS[key].label}" + ("  (local: chat only, no tools)" if PROVIDERS[key].local else ""))
        self.refresh_status()
        self.update_limits()
        self.app.refresh_context()

    async def use_model(self, key: str, model: str) -> None:
        s = self.session
        s.provider = key
        s.models[key] = model
        s.native.pop(key, None)  # model change starts a fresh native thread
        self.app.remember_model(key, model)
        prov = PROVIDERS[key]
        await self.note(f"{prov.label} · {model or 'default'}" + ("  (local: chat only, no tools)" if prov.local else ""))
        self.refresh_status()
        self.update_limits()
        self.app.refresh_context()
        save_state(self.app)

    async def pick_model(self, arg: str) -> None:
        s = self.session
        if not arg:
            await self.app.open_model_menu(self)
            return
        catalog = await self.app.load_catalog()
        q = arg.lower()
        order = [s.provider] + [k for k in catalog if k != s.provider]
        for exact in (True, False):
            for key in order:
                for m, d in catalog.get(key, []):
                    if (q in (m.lower(), d.lower())) if exact else (q in m.lower() or q in d.lower()):
                        await self.use_model(key, m)
                        return
        await self.use_model(s.provider, arg)  # allow arbitrary model ids

    async def vim_command(self, arg: str) -> None:
        app = self.app
        path = CONFIG_DIR / "init.lua"
        if arg == "edit":
            if not path.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(vimmod.TEMPLATE)
            app.cfg["vim"] = True
            app.cfg.save()
            await self.run_foreground(f"{os.environ.get('EDITOR', 'vim')} {shlex.quote(str(path))}")
        elif arg in ("", "on", "off"):
            app.cfg["vim"] = (not app.cfg["vim"]) if not arg else arg == "on"
            app.cfg.save()
        elif arg != "reload":
            await self.note("usage: /vim on|off|edit|reload", "warn")
            return
        for w in app.load_vim():
            await self.note(w, "warn")
        for v in app.views.values():
            v.setup_vim()
            v.refresh_status()
        n = sum(len(m) for m in app.vim_maps.values())
        await self.note(f"vim keys {'on' if app.cfg['vim'] else 'off'}" + (f" · {n} custom mappings from init.lua" if n else ""))

    # -- rendering ------------------------------------------------------------------
    async def render_text(self, text: str, scroll: bool = True) -> None:
        for kind, body in media.split_math(text):
            if kind == "math":
                await self.add(MathBlock(body), scroll)
            else:
                await self.add(Markdown(body), scroll)
        for p in media.find_media(text, self.session.cwd):
            await self.add_media(p, scroll)

    async def add_media(self, p: Path, scroll: bool = True) -> None:
        k = media.kind_of(p)
        if p.name not in self.session.media:
            self.session.media.append(p.name)
        if k == "image":
            await self.add(MediaFrame(str(p), p.name), scroll)
        elif k == "video":
            await self.add(VideoPlayer(p), scroll)
        elif k == "markdown":
            await self.add(Markdown(p.read_text(errors="replace")), scroll)
        elif k == "latex":
            await self.add(MathBlock(p.read_text(errors="replace")), scroll)
        else:
            await self.add(Static(Text(p.read_text(errors="replace")[:20000])), scroll)

    async def show_path(self, arg: str, force: Optional[str] = None) -> None:
        if not arg:
            await self.note("usage: /show <path to image|video|.md|.tex>", "warn")
            return
        p = Path(os.path.expanduser(shlex.split(arg)[0]))
        if not p.is_absolute():
            p = Path(self.session.cwd) / p
        if not p.is_file():
            await self.note(f"file not found: {p}", "err")
            return
        if force == "video" and media.kind_of(p) != "video":
            await self.note("that is not a video file", "warn")
            return
        await self.add_media(p.resolve())
        self.app.refresh_context()

    # -- chat turn ------------------------------------------------------------------
    def _with_context(self, prompt: str) -> str:
        """Carry the visible conversation over when a provider has no native thread for it."""
        if not self.session.history:
            return prompt
        buf, total = [], 0
        for role, text, *_ in reversed(self.session.history[-14:]):
            piece = f"{'User' if role == 'user' else 'Assistant'}: {text}"
            total += len(piece)
            if total > 14000:
                break
            buf.append(piece)
        ctx = "\n\n".join(reversed(buf))
        return (f"[Earlier conversation, possibly with a different assistant — continue seamlessly]\n"
                f"{ctx}\n\n[New message]\nUser: {prompt}")

    async def chat_turn(self, prompt: str, images: list = ()) -> None:
        s, app = self.session, self.app
        self.busy, self.t0 = True, time.time()
        self.phase = "thinking…"
        self.refresh_status()
        shown = prompt
        note_imgs = f"\n[{len(images)} image(s) attached: " + ", ".join(Path(p).name for p in images) + "]" if images else ""
        if s.title == "New chat":
            s.title = shown[:26] + ("…" if len(shown) > 26 else "")
            app.refresh_sidebar()
        tag = f"   🖼 ×{len(images)}" if images else ""
        await self.add(Static(Text("› " + shown + tag), classes="user-msg"))
        reply = ""
        before = None
        try:
            before = await asyncio.to_thread(changes.snapshot, s.cwd)
            order = app.provider_order(s)
            if not order:
                await self.note(f"{PROVIDERS[s.provider].label} isn't available — pick another with /model", "err")
                return
            for idx, key in enumerate(order):
                prov = PROVIDERS[key]
                if idx > 0:
                    await self.close_block()
                    await self.note(f"↪ switching to {prov.label} and continuing", "warn")
                s.last_provider = key
                model = s.models.get(key, prov.default_model)
                native = s.native.get(key)
                send = prompt if (native or not s.history) else self._with_context(prompt)
                outcome, text, msg = await self.consume(prov, model, native, send, images)
                reply += text
                if outcome == "ok":
                    app.remember_model(key, model or "")
                    break
                last = idx == len(order) - 1
                if outcome == "limit":
                    await self.close_block()
                    await self.note(f"{prov.label}: {msg}", "warn")
                else:
                    await self.close_block()
                    await self.note(f"{prov.label} error: {msg[:400]}", "err")
                if last:
                    break
        except asyncio.CancelledError:
            await self.close_block()
            await self.note("interrupted", "warn")
            raise
        finally:
            await self.close_block()
            if changed := await asyncio.to_thread(changes.since, before):
                await self.note(changed)
            if reply.strip():
                s.history.append(["user", prompt + note_imgs, s.last_provider])
                s.history.append(["assistant", reply, s.last_provider])
                s.turns += 1
                try:
                    app.memory.record_turn(s, shown + note_imgs, reply, s.last_provider)
                except Exception:
                    pass
            took = time.time() - self.t0
            self.busy = False
            self.call_after_refresh(self.run_queued)
            self.refresh_status()
            self.update_limits()
            app.refresh_context()
            app.refresh_sidebar()
            save_state(app)
            if app.cfg["bell"] and took > 20:
                app.bell()

    async def consume(self, prov, model, native, prompt, images=()):
        """Run one provider. Returns (outcome, text, message); outcome in ok|limit|error."""
        s, app = self.session, self.app
        text_all = ""
        effort = s.effort
        async for e in prov.stream(prompt, model=model, effort=effort, session_id=native,
                                   cwd=s.cwd, yolo=bool(app.prefs.get("yolo")),
                                   memory=app.briefing_for(s), memory_dir=str(app.memory.root) if app.cfg["memory"] else "",
                                   extra_dirs=tuple(app.scope_dirs(s)), images=tuple(str(p) for p in images)):
            if e.kind == "session":
                if e.text:
                    s.native[prov.key] = e.text
            elif e.kind == "text":
                text_all += e.text
                self.phase = "writing…"
                await self.stream_text(e.text)
            elif e.kind == "tool":
                self.phase = e.text
                await self.close_block()
                s.activity = (s.activity + [e.text])[-12:]
                if app.cfg["show_tools"]:
                    await self.add(Static(Text("⚙ " + e.text), classes="tool-note"))
                app.refresh_context()
            elif e.kind == "ratelimit":
                app.rate[prov.key] = e.data
                limits.save_live(prov.key, e.data.get("unifiedWindows") or {})
            elif e.kind == "limit":
                until = e.data.get("resetsAt") or (time.time() + 1800)
                app.limited[prov.key] = until
                hint = f" (resets {reset_clock(until)})" if e.data.get("resetsAt") else ""
                return "limit", text_all, e.text + hint
            elif e.kind == "error":
                return "error", text_all, e.text
            elif e.kind == "done":
                self.apply_usage(prov, model, e.data)
                return "ok", text_all, ""
        return "error", text_all, "stream ended unexpectedly"

    def apply_usage(self, prov, model, data: dict) -> None:
        s = self.session
        u = data.get("usage", {})
        if prov.key == "claude":
            s.ctx_used = (u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0)
                          + u.get("cache_creation_input_tokens", 0) + u.get("output_tokens", 0))
            mu = data.get("modelUsage") or {}
            win = max([v.get("contextWindow", 0) for v in mu.values()] or [0])
            s.ctx_window = win or prov.context_window(model)
            s.cost += data.get("cost") or 0.0
        else:
            s.ctx_used = (u.get("input_tokens") or 0) + (u.get("output_tokens") or 0)
            s.ctx_window = prov.context_window(model)

    # streaming markdown ---------------------------------------------------------------
    async def stream_text(self, chunk: str) -> None:
        if self._md is None:
            self._md = Markdown("")
            await self.add(self._md)
            self._stream = Markdown.get_stream(self._md)
            self._text = ""
        self._text += chunk
        await self._stream.write(chunk)
        now = time.time()
        if now - self._last_flush > 0.08:
            self._last_flush = now
            self.log_.scroll_end(animate=False)

    async def close_block(self) -> None:
        if self._md is None:
            return
        md, stream, text = self._md, self._stream, self._text
        self._md = self._stream = None
        await stream.stop()
        needs_rich = bool(media.DISPLAY_RE.search(text)) or bool(media.find_media(text, self.session.cwd)) \
            or bool(media.INLINE_RE.search(text))
        if needs_rich:
            await md.remove()
            await self.render_text(text)
        self.log_.scroll_end(animate=False)

    # -- shell ----------------------------------------------------------------------
    async def shell(self, cmd: str) -> None:
        s = self.session
        await self.add(Static(Text(f"$ {cmd}"), classes="shell-cmd"))
        first = cmd.split()[0] if cmd.split() else ""
        if first == "cd":
            await self.change_dir(cmd[2:].strip() or "~")
            return
        if first in ("clear", "reset"):
            await self.log_.remove_children()
            return
        if first in FULLSCREEN and len(cmd.split()) <= 2:
            await self.run_foreground(cmd)
            return
        self.busy, self.t0 = True, time.time()
        self.phase = "running " + cmd[:36]
        self.refresh_status()
        out = Static("", classes="shell-out")
        await self.add(out)
        env = dict(os.environ, TERM="xterm-256color", CLICOLOR_FORCE="1", FORCE_COLOR="1",
                   PAGER="cat", GIT_PAGER="cat")
        sh = os.environ.get("SHELL", "/bin/zsh")
        flags = "-ilc" if self.app.cfg["shell_interactive"] else "-lc"
        pid, fd = spawn([sh, flags, cmd], s.cwd, env, max(40, self.log_.size.width - 6), 40)
        os.set_blocking(fd, False)
        self._proc_fd = fd
        loop = asyncio.get_running_loop()
        chunks: asyncio.Queue = asyncio.Queue()

        def read() -> None:
            try:
                data = os.read(fd, 65536)
            except BlockingIOError:
                return
            except OSError:
                data = b""
            if not data:
                loop.remove_reader(fd)
            chunks.put_nowait(data)

        loop.add_reader(fd, read)
        buf, last, reaped = "", 0.0, False
        try:
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            while True:
                try:
                    data = await asyncio.wait_for(chunks.get(), 0.2)
                except asyncio.TimeoutError:
                    if last:
                        out.update(Text.from_ansi(clean_output(buf)))
                        self.log_.scroll_end(animate=False)
                        last = 0.0
                    continue
                if not data:
                    break
                buf = (buf + decoder.decode(data))[-200_000:]
                now = time.time()
                if now - last > 0.06:
                    out.update(Text.from_ansi(clean_output(buf)))
                    self.log_.scroll_end(animate=False)
                    last = now
                else:
                    last = last or 1e-9
            _, status = await asyncio.to_thread(os.waitpid, pid, 0)
            reaped = True
            rc = os.waitstatus_to_exitcode(status)
            out.update(Text.from_ansi(clean_output(buf)))
            if rc != 0:
                await self.note(f"exit {rc}", "err")
            # surface any media the command produced/mentioned
            for m in media.find_media(clean_output(buf), s.cwd):
                await self.add_media(m)
        except asyncio.CancelledError:
            await self.note("interrupted", "warn")
            raise
        finally:
            loop.remove_reader(fd)
            self._proc_fd = 0
            if not reaped:
                try:
                    os.killpg(pid, signal.SIGKILL)
                    os.waitpid(pid, 0)
                except OSError:
                    pass
            os.close(fd)
            self.busy = False
            self.call_after_refresh(self.run_queued)
            self.refresh_status()
            self.app.refresh_context()
            self.log_.scroll_end(animate=False)

    async def run_foreground(self, cmd: str) -> None:
        if not cmd:
            return
        await self.add(Static(Text(f"$ {cmd}  (full-screen)"), classes="shell-cmd"))
        with self.app.suspend():
            subprocess.call(os.environ.get("SHELL", "/bin/zsh") + " -lc " + shlex.quote(cmd),
                            shell=True, cwd=self.session.cwd)
        self.refresh_status()


# ------------------------------------------------------------------- app -----------
class NavTree(Tree):
    ICON_NODE = "▸ "
    ICON_NODE_EXPANDED = "▾ "
    auto_expand = True  # clicking a section/subsection/project name folds or unfolds it
    """Sidebar tree. `n` starts a new chat inside the highlighted section / project / folder."""
    BINDINGS = [Binding("n", "new_here", "New chat here", show=False)]

    def action_new_here(self) -> None:
        err = self.app.chat_home_error(self.app.sel_node or None)
        if err:
            self.app.notify(err, severity="warning", timeout=4)
            return
        self.app.run_worker(self.app.new_session(node_id=self.app.sel_node or None))

    def _data_at(self, event):
        try:
            node = self.get_node_at_line(event.y + int(self.scroll_offset.y))
        except Exception:
            node = None
        return node.data if node is not None else None

    def _depth(self, node) -> int:
        d, cur = 0, node.parent
        while cur is not None and cur is not self.root:
            d, cur = d + 1, cur.parent
        return d

    async def on_click(self, event: events.Click) -> None:
        if self._eat_click:
            self._eat_click = False
            event.prevent_default()
            event.stop()
            return
        data = self._data_at(event)
        if event.button == 1 and data and data[0] == "node":
            try:
                node = self.get_node_at_line(event.y + int(self.scroll_offset.y))
            except Exception:
                node = None
            if node is not None and node.allow_expand and event.x <= self._depth(node) * 2 + 2:
                node.toggle()  # clicked the ▸/▾ arrow
                (self.app.collapsed.discard if node.is_expanded else self.app.collapsed.add)(data[1])
                save_state(self.app)
                event.prevent_default()
                event.stop()
                return
        if event.button == 3:  # right click -> context menu
            event.prevent_default()
            event.stop()
            self.app.open_menu(data, event.screen_x, event.screen_y)
        elif event.button == 1 and data and data[0] == "node" and data[1] and event.x >= self.size.width - 4:
            n = self.app.ws.get(data[1])
            if n and n["kind"] in ("section", "sub", "project"):  # the "+" at the right edge of the row
                event.prevent_default()
                event.stop()
                self.app.plus_clicked(n, event.screen_x, event.screen_y)

    def on_resize(self, event: events.Resize) -> None:
        self.app.refresh_sidebar()  # re-pad the right-aligned "+"

    # ---- drag & drop: press on a chat/project/subsection/…, drag onto a target, release ----
    _press = None
    _drag = False
    _ghost = None
    _eat_click = False

    def on_mouse_down(self, event: events.MouseDown) -> None:
        self._eat_click = False
        self._press, self._drag = None, False
        if event.button != 1:
            return
        data = self._data_at(event)
        if data and (data[0] == "chat" or (data[0] == "node" and data[1])):
            self._press = (data, event.screen_x, event.screen_y)
            self.capture_mouse()

    def _target(self, event):
        """-> (target data | None for empty space | 'OUT' when outside the tree, line | None)"""
        if not (0 <= event.x < self.size.width and 0 <= event.y < self.size.height):
            return "OUT", None
        line = event.y + int(self.scroll_offset.y)
        try:
            node = self.get_node_at_line(line)
        except Exception:
            node = None
        return (node.data if node is not None and node.data else None), (line if node is not None else None)

    def on_mouse_move(self, event: events.MouseMove) -> None:
        if not self._press:
            return
        src, sx, sy = self._press
        if not self._drag:
            if abs(event.screen_y - sy) < 1 and abs(event.screen_x - sx) < 3:
                return
            self._drag = True
            self._ghost = DragGhost("")
            self.screen.mount(self._ghost)
        tgt, line = self._target(event)
        ok, text = self.app.drag_preview(src, tgt)
        g = self._ghost
        if g is not None:
            g.update(Text(text if ok else "✕ " + text))
            g.set_class(ok, "ok")
            g.set_class(not ok, "bad")
            sw, sh = self.app.size
            g.styles.offset = (min(event.screen_x + 2, max(0, sw - 40)), min(event.screen_y + 1, sh - 1))
        if line is not None and tgt != "OUT":
            self.cursor_line = line

    def cancel_drag(self) -> bool:
        if not self._press:
            return False
        was = self._drag
        self._end()
        return was

    def _end(self) -> None:
        self.release_mouse()
        if self._ghost is not None:
            self._ghost.remove()
        self._ghost, self._press, self._drag = None, None, False

    def on_mouse_up(self, event: events.MouseUp) -> None:
        if not self._press:
            return
        src, dragging = self._press[0], self._drag
        tgt, _ = self._target(event)
        self._end()
        if dragging:
            self._eat_click = True
            event.stop()
            event.prevent_default()
            if tgt != "OUT":
                self.app.drop(src, tgt)


class AitermApp(App):
    CSS_PATH = "app.tcss"
    ENABLE_COMMAND_PALETTE = False
    TITLE = "Harnesser"
    BINDINGS = [Binding("escape", "interrupt", "Interrupt", priority=True)]
    ACTIONS = {"new": "new", "next": "cycle(1)", "prev": "cycle(-1)", "sidebar": "toggle_sidebar",
               "context": "toggle_context", "effort": "effort", "model": "model_menu",
               "settings": "settings", "tracker": "tracker", "split": "split", "term": "term",
               "pane": "pane(1)", "closepane": "close_pane", "quit": "quit"}
    PANE_ACTIONS = ("split", "term", "pane", "close_pane")  # the only shortcuts a terminal pane doesn't get
    MAX_PANES = 3

    def __init__(self, start_dir: Optional[str] = None):
        self.cfg = Settings(CONFIG_DIR / "settings.json")  # before super().__init__: CSS variables read it
        super().__init__()
        self.rebuild_bindings()
        self.views: dict[str, SessionView] = {}
        self.active_id = ""
        self.prefs: dict = {"auto": True, "yolo": False}
        self.limited: dict[str, float] = {}
        self.rate: dict[str, dict] = {}
        self.start_dir = start_dir or os.getcwd()
        self.ws = Workspace(CONFIG_DIR / "workspace.json")
        self.memory = Memory(CONFIG_DIR / "memory", self.ws)
        self.collapsed: set[str] = set()
        self.sel_node = ""  # highlighted container node in the sidebar
        self.panes: list[str] = []  # keys of the visible panes, left to right (chat ids / terminal ids)
        self.focus_key = ""
        self.terms: dict[str, TerminalPane] = {}
        self._term_n = 0
        self._quit_at = 0.0
        self.catalog: dict[str, list] = {}
        self._catalog_at = 0.0
        self.vim_maps: dict = {}
        self.sync_config()

    # ---------------------------------------------------------- settings ----------
    def rebuild_bindings(self) -> None:
        """Global shortcuts from Settings ▸ Keybinds (escape is fixed)."""
        b = [Binding("escape", "interrupt", "Interrupt", priority=True)]
        for act, target in self.ACTIONS.items():
            b.append(Binding(self.cfg.key(act), target, KEYMAP[act][1], priority=True))
        self._bindings = BindingsMap(b)
        try:
            self.refresh_bindings()
        except Exception:
            pass

    def check_action(self, action: str, parameters: tuple) -> Optional[bool]:
        if getattr(self.screen, "capturing", None):  # Settings is waiting for a new key combo
            return False
        if isinstance(self.focused, TerminalPane) and action not in self.PANE_ACTIONS:
            return False  # everything else is typed into the terminal
        return True

    def sync_config(self) -> None:
        prov_mod.CONFIG.update({k: self.cfg[k] for k in
                                ("ollama_url", "lmstudio_url", "llamacpp_url", "local_ctx", "temperature")})

    def load_vim(self) -> list[str]:
        self.vim_maps, _, _, warns = vimmod.load_lua(CONFIG_DIR / "init.lua")
        return warns

    # models ----------------------------------------------------------------------
    def usable(self) -> dict:
        hidden = {x.strip().lower() for x in str(self.cfg["hidden_providers"]).split(",")}
        return {k: p for k, p in PROVIDERS.items() if k not in hidden and p.available()}

    async def load_catalog(self, max_age: float = 60) -> dict:
        if not self.catalog or time.time() - self._catalog_at > max_age:
            provs = self.usable()

            async def one(p):
                try:
                    return await asyncio.wait_for(p.models(), 25)
                except Exception:  # noqa: BLE001 - one broken tool must not hide the others
                    return []
            got = await asyncio.gather(*(one(p) for p in provs.values()))
            self.catalog = {k: v for k, v in zip(provs, got) if v}
            self._catalog_at = time.time()
        return self.catalog

    def remember_model(self, key: str, model: str) -> None:
        rec = [r for r in self.prefs.get("recent", []) if r != [key, model]]
        self.prefs["recent"] = [[key, model], *rec][:10]

    # panes -----------------------------------------------------------------------
    def layout_panes(self) -> None:
        stack = self.query_one("#stack")
        widgets = {**self.views, **self.terms}
        for key, w in widgets.items():
            w.display = key in self.panes
            w.set_class(len(self.panes) > 1 and key == self.focus_key, "-focused")
        prev = None
        for key in self.panes:  # keep on-screen order = self.panes order
            w = widgets[key]
            if prev is None:
                if stack.children[0] is not w:
                    stack.move_child(w, before=stack.children[0])
            else:
                stack.move_child(w, after=prev)
            prev = w
        split = len(self.panes) > 1
        stack.set_class(split, "-split")
        ctx = self.query_one("#context")
        ctx.display = bool(self.cfg["show_context"]) and not (split and self.cfg["split_hides_context"])

    def pane_focused(self, key: str) -> None:
        if key not in self.panes or key == self.focus_key:
            return
        self.focus_key = key
        for k, w in {**self.views, **self.terms}.items():
            w.set_class(len(self.panes) > 1 and k == key, "-focused")
        if key in self.views:
            self.active_id = key
            self.refresh_sidebar()
            self.refresh_context()

    def focus_on(self, key: str) -> None:
        self.pane_focused(key)
        if key in self.views:
            self.views[key].prompt.focus()
        else:
            self.terms[key].focus()

    def _add_pane(self, key: str) -> bool:
        if len(self.panes) >= self.MAX_PANES:
            self.notify(f"{self.MAX_PANES} panes is the limit — close one first (F7)", severity="warning")
            return False
        at = self.panes.index(self.focus_key) + 1 if self.focus_key in self.panes else len(self.panes)
        self.panes.insert(at, key)
        return True

    async def split_chat(self, title: str = "") -> None:
        if len(self.panes) >= self.MAX_PANES:
            self._add_pane("")
            return
        sid = next((k for k, v in self.views.items() if title and title.lower() in v.session.title.lower()
                    and k not in self.panes), "")
        if title and not sid:
            self.notify(f"no other chat matches “{title}”", severity="warning")
            return
        if not sid:
            sid = (await self.new_session(show=False)).id
        self._add_pane(sid)
        self.layout_panes()
        self.call_after_refresh(self.focus_on, sid)

    async def split_term(self) -> None:
        self._term_n += 1
        key = f"term{self._term_n}"
        cur = self.views.get(self.active_id)
        if not self._add_pane(key):
            return
        pane = TerminalPane(key, cur.session.cwd if cur else self.start_dir, str(self.cfg["terminal_shell"]))
        self.terms[key] = pane
        await self.query_one("#stack").mount(pane)
        self.layout_panes()
        self.call_after_refresh(self.focus_on, key)

    def close_pane(self, key: str = "") -> None:
        key = key or self.focus_key
        if key not in self.panes:
            return
        rest = [k for k in self.panes if k != key]
        if not any(k in self.views for k in rest):  # always keep a chat on screen
            rest.insert(0, self.active_id if self.active_id != key else next(iter(self.views)))
        i = self.panes.index(key)
        self.panes = rest
        term = self.terms.pop(key, None)
        if term:
            term.remove()
        if self.active_id not in rest:
            self.active_id = next(k for k in rest if k in self.views)
        self.focus_key = ""
        self.layout_panes()
        self.focus_on(rest[max(0, min(i - 1, len(rest) - 1))])

    def unsplit(self, keep: str) -> None:
        for k in [k for k in self.panes if k != keep]:
            self.close_pane(k)

    async def action_split(self) -> None:
        await self.split_chat()

    async def action_term(self) -> None:
        await self.split_term()

    def action_pane(self, d: int) -> None:
        if len(self.panes) > 1:
            i = self.panes.index(self.focus_key) if self.focus_key in self.panes else 0
            self.focus_on(self.panes[(i + d) % len(self.panes)])

    def action_close_pane(self) -> None:
        if len(self.panes) > 1:
            self.close_pane()

    async def action_quit(self) -> None:
        if self.cfg["confirm_quit"] and time.time() - self._quit_at > 2:
            self._quit_at = time.time()
            self.notify("press again to quit", timeout=2)
            return
        self.exit()

    async def action_effort(self) -> None:
        v = self.views.get(self.active_id)
        if v:
            self.open_effort(v)

    def action_settings(self) -> None:
        self.open_settings()

    def action_tracker(self) -> None:
        self.open_tracker()

    def open_effort(self, v: "SessionView") -> None:
        def done(r) -> None:
            if not r:
                return
            mode, level = r
            v.session.effort = level
            if mode == "save":
                self.cfg["default_effort"] = level
                self.cfg.save()
            v.refresh_status()
            self.refresh_context()
            v.run_worker(v.note(f"effort → {level}" + (" (saved as the default for new chats)" if mode == "save" else " (this chat only)")))
        self.push_screen(EffortScreen(list(EFFORTS), v.session.effort or "medium", self.cfg["language"]), done)

    def apply_settings(self) -> None:
        st = self.cfg
        self.refresh_css()
        lang = st["language"]
        self.query_one("#btn-settings", Button).label = "⚙ " + tr(lang, "settings")
        self.query_one("#btn-tracker", Button).label = "▤ " + tr(lang, "tracker")
        self.query_one(".section", Static).update(tr(lang, "workspace"))
        self.rebuild_bindings()
        for v in self.views.values():
            v.update_limits()
        self.query_one("#sidebar").styles.width = int(st["sidebar_width"])
        ctx = self.query_one("#context")
        ctx.styles.width = int(st["context_width"])
        ctx.display = bool(st["show_context"])
        self.query_one("#logo").display = bool(st["show_logo"])
        self.sync_config()
        self._catalog_at = 0.0  # look again (addresses / hidden providers may have changed)
        for w in self.load_vim() if st["vim"] else []:
            self.notify(w, severity="warning")
        for v in self.views.values():
            v.setup_vim()
        self.layout_panes()
        self.refresh_sidebar()
        self.refresh_context()

    def open_settings(self) -> None:
        def done(r) -> None:
            if not r:
                return
            prefs = r.pop("_prefs", {})
            for k, v in r.items():
                self.cfg[k] = v
            self.cfg["auto"], self.cfg["yolo"] = prefs.get("auto", True), prefs.get("yolo", False)
            self.prefs.update(prefs)
            self.cfg.save()
            self.apply_settings()
            save_state(self)
            for v in self.views.values():
                v.refresh_status()
            self.notify(tr(self.cfg["language"], "saved"), timeout=2)
        st = self.memory.stats()
        found = []
        for k, p in PROVIDERS.items():
            n = len(self.catalog.get(k, []))
            found.append(f"{p.label:<12} " + (f"{n} model{'s' if n != 1 else ''}" if n else
                                              "installed" if p.available() else "not installed"))
        info = {
            "found": "\n".join(found),
            "labels": {k: p.label for k, p in PROVIDERS.items()},
            "memory": f"{st['facts']} facts · {st['projects']} projects · {st['chats']} chats remembered\n{self.memory.root}",
            "open_memory": lambda: subprocess.Popen(["open", str(self.memory.root)]),
            "about": f"Harnesser {__version__} — one workspace for every assistant on this computer\n\n"
                     f"config      {CONFIG_DIR}\nsettings    {CONFIG_DIR / 'settings.json'}\n"
                     f"memory      {self.memory.root}\n\nproviders   " +
                     ", ".join(f"{p.label} ({'installed' if p.available() else 'missing'})" for p in PROVIDERS.values()),
        }
        self.push_screen(SettingsScreen(self.cfg, self.prefs,
                                        [k for k, p in PROVIDERS.items() if p.available()], info), done)

    def on_button_pressed(self, ev: Button.Pressed) -> None:
        if ev.button.id == "btn-settings":
            ev.stop()
            self.open_settings()
        elif ev.button.id == "btn-tracker":
            ev.stop()
            self.open_tracker()

    def briefing_for(self, s: Session) -> str:
        text = self.memory.briefing(s) if self.cfg["memory"] else ""
        instr = str(self.cfg["instructions"]).strip()
        lang = self.cfg["language"]
        if lang != "en":
            instr = (instr + "\n" if instr else "") + f"Reply in {LANG_NAMES.get(lang, lang)} unless the user writes in another language."
        if instr:
            text = f"# Standing instructions from the user (follow these in every chat)\n{instr}\n\n" + text
        return text

    def open_tracker(self, project_id: Optional[str] = None) -> None:
        if project_id is None:
            v = self.views.get(self.active_id)
            proj = self.memory.project_of(v.session) if v else None
            project_id = proj["id"] if proj else None

        def closed(_) -> None:
            self.refresh_sidebar()
            self.refresh_context()
        self.push_screen(TrackerScreen(self.ws, self.memory.tracker, project_id), closed)

    async def open_model_menu(self, v: "SessionView", x: int = 0, y: int = 0) -> None:
        s = v.session
        if not self.catalog:
            self.notify("looking for models…", timeout=2)
        catalog = await self.load_catalog()
        names = {(k, m): d for k, ms in catalog.items() for m, d in ms}
        rows = [("Recently used", f"{k}|{m}", f"{PROVIDERS[k].label} · {names.get((k, m), m or 'default')}")
                for k, m in self.prefs.get("recent", []) if k in catalog][: int(self.cfg["recent_count"])]
        for k, ms in catalog.items():
            group = PROVIDERS[k].label + (" — on this computer" if PROVIDERS[k].local else "")
            rows += [(group, f"{k}|{m}", d) for m, d in ms]
        rows.append(("Options", "effort|", "Reasoning effort…"))
        cur = f"{s.provider}|{s.models.get(s.provider) or PROVIDERS[s.provider].default_model}"

        def done(r) -> None:
            if not r:
                v.prompt.focus()
                return
            key, model = r.split("|", 1)
            if key == "effort":
                self.open_effort(v)
            else:
                v.run_worker(v.use_model(key, model), exclusive=False)
                v.prompt.focus()
        self.push_screen(ModelPicker(rows, cur), done)

    async def action_model_menu(self) -> None:
        v = self.views.get(self.active_id)
        if v:
            self.run_worker(self.open_model_menu(v), exclusive=False)

    def get_css_variables(self) -> dict:
        v = super().get_css_variables()
        v.update(self.cfg.css_vars())
        return v

    # layout ---------------------------------------------------------------------------
    def compose(self) -> ComposeResult:
        with Horizontal(id="root"):
            with Vertical(id="sidebar"):
                yield Logo(id="logo")
                yield Static("WORKSPACE", classes="section")
                tree = NavTree("workspace", id="chats")
                tree.show_root = False
                tree.guide_depth = 2
                yield tree
                with Horizontal(id="footer"):
                    yield Button("⚙ Settings", id="btn-settings")
                    yield Button("▤ Tracker", id="btn-tracker")
            with Vertical(id="centre"):
                yield Static("", id="topbar")
                yield Horizontal(id="stack")
            yield Static("", id="context")

    async def on_mount(self) -> None:
        st = load_state()
        self.prefs.update(st.get("prefs", {}))
        self.collapsed = set(st.get("collapsed", []))  # remembered folds of sections / subsections / projects
        default_provider = (self.cfg["default_provider"] if self.cfg["default_provider"] in PROVIDERS and
                            PROVIDERS[self.cfg["default_provider"]].available() else
                            next((k for k, p in PROVIDERS.items() if p.available()), "claude"))
        self.prefs.setdefault("auto", True)
        if "auto" in self.cfg.data and not st.get("prefs"):
            self.prefs["auto"], self.prefs["yolo"] = self.cfg["auto"], self.cfg["yolo"]
        self.default_provider = default_provider
        for w in self.load_vim() if self.cfg["vim"] else []:
            self.notify(w, severity="warning")
        for raw in st.get("sessions", []):
            try:
                s = Session(**raw)
            except TypeError:
                continue
            if not s.history and s.title == "New chat" and s.id != st.get("active"):
                continue  # drop never-used empty chats
            if s.provider not in PROVIDERS:
                s.provider = default_provider
            await self._mount_session(s)
        if not self.views:
            s = Session.new(default_provider, self.start_dir)
            await self._mount_session(s)
        self.apply_settings()
        self.ws.scan()
        for v in self.views.values():
            n = self.ws.get(v.session.node) if v.session.node else None
            if v.session.node and (not n or n["kind"] in ("section", "sub")):
                v.session.node = ""  # chats can't live in sections; old section chats go to the Inbox
            self.memory.import_history(v.session)
        self.refresh_sidebar()
        target = st.get("active") if st.get("active") in self.views else next(iter(self.views))
        self.activate(target)
        self.set_interval(5.0, self.refresh_context)
        self.set_interval(0.12, self._pulse_tick)
        self.set_interval(1.0, self.refresh_context_light)
        self.run_worker(self.load_catalog(), exclusive=False)  # find installed models in the background

    async def _mount_session(self, s: Session) -> SessionView:
        s.mode = "chat"
        v = SessionView(s)
        v.display = False  # shown once it is put in a pane
        self.views[s.id] = v
        await self.query_one("#stack").mount(v)
        self.refresh_sidebar()
        return v

    # sessions -------------------------------------------------------------------------
    async def new_session(self, mode: str = "chat", node_id: Optional[str] = None, show: bool = True) -> Session:
        cur = self.views.get(self.active_id)
        prov = cur.session.provider if cur else getattr(self, "default_provider", "claude")
        s = Session.new(prov, cur.session.cwd if cur else self.start_dir)
        s.mode = "chat"  # every tab is a Claude Code / Codex session; `!cmd` runs a one-off shell command
        s.effort = self.cfg["default_effort"] or ""
        if node_id is None and cur:
            node_id = cur.session.node
        if node_id and self.ws.get(node_id):
            s.node = node_id
            node = self.ws.get(node_id)
            proj = self.ws.project_of(node_id)
            if proj and self.ws.folders_of(proj):
                s.cwd = self.ws.folders_of(proj)[0]
        s.models = dict(cur.session.models) if cur else {}
        await self._mount_session(s)
        if show:
            self.activate(s.id)
        save_state(self)
        return s

    async def close_session(self, sid: str) -> None:
        if len(self.views) <= 1:
            self.views[sid].session.history.clear()
            await self.views[sid].log_.remove_children()
            return
        ids = list(self.views)
        i = ids.index(sid)
        v = self.views.pop(sid)
        await v.remove()
        other_chat = ids[max(0, i - 1)] if i else ids[1]
        if sid in self.panes and len(self.panes) > 1 and any(k in self.views for k in self.panes if k != sid):
            self.panes.remove(sid)
            if self.active_id == sid:
                self.active_id = next(k for k in self.panes if k in self.views)
            self.focus_key = ""
            self.layout_panes()
            self.focus_on(self.active_id)
        else:
            if sid in self.panes:
                self.panes[self.panes.index(sid)] = other_chat
            if self.focus_key == sid:
                self.focus_key = ""
            self.activate(other_chat if sid == self.active_id else self.active_id)
        save_state(self)

    def activate(self, sid: str) -> None:
        self.active_id = sid
        if sid not in self.panes:  # show it in the focused pane (or the only one)
            if self.focus_key in self.panes:
                self.panes[self.panes.index(self.focus_key)] = sid
                term = self.terms.pop(self.focus_key, None)
                if term:
                    term.remove()
            elif self.panes:
                self.panes[0] = sid
            else:
                self.panes = [sid]
        self.focus_key = sid
        self.layout_panes()
        self.refresh_sidebar()
        self.refresh_context()
        v = self.views[sid]
        v.refresh_status()
        v.prompt.focus()

    # ---- sidebar labels (rebuilt on structure changes; pulsed in place while work is running) ----
    def _chat_label(self, sid: str, pulse: Optional[str] = None) -> Text:
        v = self.views[sid]
        s = v.session
        color = getattr(PROVIDERS.get(s.last_provider or s.provider), "color", "#999")
        t = Text()
        t.append("✦ ", style=color)
        title = s.title[:22]
        t.append(title, style="bold #ffffff" if sid == self.active_id else "bold #d8d8d8")
        if v.busy:  # pulsing dot pinned to the right edge
            depth = getattr(self, "_chat_depth", {}).get(sid, 1)
            width = (self.query_one("#chats").size.width or 30)
            room = width - (depth + 1) * 2 - 3 - 2 - len(title) - 2
            t.append(" " * max(1, room) + "●", style=pulse or self.cfg.colors["pulse"])
        return t

    def _busy_nodes(self) -> set[str]:
        """Ids of every sidebar node that contains a chat that is working right now."""
        out: set[str] = set()
        for v in self.views.values():
            if not v.busy:
                continue
            nid = v.session.node if self.ws.get(v.session.node) else ""
            out.add(nid)
            cur = self.ws.get(nid) if nid else None
            while cur and cur["parent"]:
                out.add(cur["parent"])
                cur = self.ws.get(cur["parent"])
        return out

    def _node_label(self, n: dict, depth: int, width: int, pulse: Optional[str] = None) -> Text:
        style = {"section": "bold #b0b0b0", "sub": "bold #d2d2d2", "project": "bold #f2f2f2", "folder": "#b4b4b4"}[n["kind"]]
        glyph = {"section": "", "sub": "", "project": "◆ ", "folder": "▪ "}[n["kind"]]
        name = glyph + (n["name"].upper() if n["kind"] == "section" else n["name"])
        label = Text(name, style=style)
        right: list[tuple[str, str]] = []          # marks pinned to the right edge
        if n["kind"] == "project":
            todo, doing, _ = self.memory.tracker.counts(n)
            if todo + doing:
                right.append((f"{todo + doing}", "#6b6b6b"))
        if pulse:
            right.append(("●", pulse))
        if n["kind"] in ("section", "sub", "project"):   # "+" = new chat here (click it)
            right.append(("+", "bold #5f87d7"))
        if right:
            used = sum(len(t) for t, _ in right) + (len(right) - 1)
            room = width - (depth + 1) * 2 - 3 - len(name) - used - 1
            label.append(" " * max(1, room))
            for i, (t, st) in enumerate(right):
                label.append(("" if i == 0 else " ") + t, style=st)
        return label

    def refresh_sidebar(self) -> None:
        tree = self.query_one("#chats", NavTree)
        tree.clear()
        root = tree.root
        self._chat_tn: dict[str, object] = {}
        self._node_tn: dict[str, tuple] = {}
        self._pulsing: set[str] = set()
        busy_nodes = self._busy_nodes()
        pulse = self.cfg.colors["pulse"]

        self._chat_depth: dict[str, int] = {}

        def add_chats(parent, node_id: str, depth: int = 1) -> None:
            for sid, v in self.views.items():
                filed = v.session.node if self.ws.get(v.session.node) else ""
                if filed == node_id:
                    self._chat_depth[sid] = depth
                    self._chat_tn[sid] = parent.add_leaf(self._chat_label(sid), data=("chat", sid))

        width = tree.size.width or 30

        def add_node(parent, n: dict, depth: int = 0) -> None:
            tn = parent.add(self._node_label(n, depth, width, pulse if n["id"] in busy_nodes else None),
                            data=("node", n["id"]), expand=n["id"] not in self.collapsed)
            self._node_tn[n["id"]] = (tn, n, depth, width)
            for c in self.ws.children(n["id"]):
                add_node(tn, c, depth + 1)
            add_chats(tn, n["id"], depth + 1)

        # chats not filed anywhere
        inbox_has = any(not self.ws.get(v.session.node) for v in self.views.values())
        if inbox_has:
            inbox = root.add(Text("INBOX", style="bold #8a8a8a"), data=("node", ""), expand="" not in self.collapsed)
            add_chats(inbox, "")
        for n in self.ws.children(None):
            add_node(root, n)
        active = self._chat_tn.get(self.active_id)
        if active is not None:
            tree.move_cursor(active)

    def _pulse_tick(self) -> None:
        """Blue pulse on every chat / project / section that has work running (updates labels in place)."""
        busy = [sid for sid, v in self.views.items() if v.busy]
        if not busy and not getattr(self, "_pulsing", None) and not getattr(self, "_pulsing_chats", None):
            return
        col = pulse_hex(self.cfg.colors["pulse"], time.time())
        for sid in set(busy) | getattr(self, "_pulsing_chats", set()):
            tn = getattr(self, "_chat_tn", {}).get(sid)
            if tn is not None:
                tn.set_label(self._chat_label(sid, col))
        self._pulsing_chats = set(busy)
        active_nodes = self._busy_nodes()
        for nid in active_nodes | getattr(self, "_pulsing", set()):
            ent = getattr(self, "_node_tn", {}).get(nid)
            if ent:
                tn, n, depth, width = ent
                tn.set_label(self._node_label(n, depth, width, col if nid in active_nodes else None))
        self._pulsing = {n for n in active_nodes if n in getattr(self, "_node_tn", {})}

    def on_tree_node_selected(self, ev: Tree.NodeSelected) -> None:
        data = ev.node.data
        if data and data[0] == "chat" and data[1] in self.views:
            self.activate(data[1])
        elif data and data[0] == "node":
            self.sel_node = data[1]

    def on_tree_node_highlighted(self, ev: Tree.NodeHighlighted) -> None:
        data = ev.node.data
        if data and data[0] == "node":
            self.sel_node = data[1]
        elif data and data[0] == "chat":
            v = self.views.get(data[1])
            self.sel_node = (v.session.node if v and self.ws.get(v.session.node) else "") if v else ""

    # ----------------------------------------------------- menus, dialogs, scope -----
    def chat_home_error(self, node_id: Optional[str]) -> Optional[str]:
        """Chats may live anywhere in the tree (a plain chat filed there, not a chat *with* the section)."""
        return None

    def scope_dirs(self, s: Session) -> list[str]:
        """Extra folders a chat may touch: every source folder of its project."""
        n = self.ws.get(s.node) if s.node else None
        p = self.ws.project_of(n["id"]) if n else None
        return [d for d in (self.ws.folders_of(p) if p else []) if d != s.cwd]

    def plus_clicked(self, n: dict, x: int, y: int) -> None:
        """The "+" on a row starts a new AI chat filed under that section / subsection / project."""
        self.run_worker(self.new_session(node_id=n["id"]), exclusive=False)

    def open_menu(self, data, x: int, y: int) -> None:
        for m in self.screen.query(ContextMenu):
            m.remove()
        self.screen.mount(ContextMenu(self.menu_items(data), data, x, y))

    def menu_items(self, data) -> list:
        if data and data[0] == "chat":
            return [("Rename chat", "chat-rename"), ("Move to…", "moveto"), ("Move to Inbox", "chat-inbox"),
                    None, ("Close chat", "chat-close")]
        node = self.ws.get(data[1]) if data and data[0] == "node" and data[1] else None
        if node is None:
            items = [("New section", "mk-section"), ("New project", "mk-project")]
            if self.ws.deleted:
                items += [None, ("Recently deleted…", "deleted")]
            return items
        k = node["kind"]
        if k in ("section", "sub"):
            items = [("New subsection", "mk-sub"), ("New project", "mk-project")]
            if k == "section":
                items.append(("New section", "mk-section"))
                if self.ws.deleted:
                    items.append(("Recently deleted…", "deleted"))
        elif k == "project":
            items = [("New chat here", "chat-new", "n"), ("New folder", "mk-folder"), None,
                     ("Tracker…", "tracker"), ("Edit project…", "edit")]
            if self.ws.folders_of(node):
                items.append(("Reveal in Finder", "reveal"))
        else:
            items = [("New chat here", "chat-new", "n"), ("New subfolder", "mk-folder")]
        items.append(None)
        if k != "section":
            items.append(("Move to…", "moveto"))
        items += [("Move up", "up"), ("Move down", "down")]
        if k != "project":
            items.append(("Rename", "rename"))
        items += [None, ("Delete", "delete")]
        return items

    # ----- drag & drop -----
    def _chat_node(self, sid: str) -> str:
        v = self.views.get(sid)
        return v.session.node if v and self.ws.get(v.session.node) else ""

    def _resolve_drop(self, src, tgt):
        """-> ('chat', sid, node_id) | ('node', nid, parent, before). Raises ValueError with a reason."""
        kind, ident = src
        if tgt == "OUT":
            raise ValueError("Drop it on the sidebar")
        if kind == "chat":
            if tgt is None or tgt == ("node", ""):
                return ("chat", ident, "")
            dest = self._chat_node(tgt[1]) if tgt[0] == "chat" else tgt[1]
            err = self.chat_home_error(dest)
            if err:
                raise ValueError(err)
            return ("chat", ident, dest)
        if tgt is not None and tgt[0] == "chat":
            nid = self._chat_node(tgt[1])
            tgt = ("node", nid) if nid else None
        if tgt == ("node", ""):
            raise ValueError("The Inbox is only for chats")
        parent, before = self.ws.plan_drop(ident, tgt[1] if tgt else None)
        return ("node", ident, parent, before)

    def drag_preview(self, src, tgt) -> tuple[bool, str]:
        name = (self.views[src[1]].session.title if src[0] == "chat" and src[1] in self.views
                else (self.ws.get(src[1]) or {}).get("name", "?"))
        try:
            r = self._resolve_drop(src, tgt)
        except ValueError as e:
            return False, str(e)
        if r[0] == "chat":
            dest = self.ws.breadcrumb(r[2]) if r[2] else "Inbox"
            return True, f"{name} → {dest}"
        parent, before = r[2], r[3]
        dest = self.ws.breadcrumb(parent) if parent else "top level"
        pos = f" (before {self.ws.get(before)['name']})" if before else ""
        return True, f"{name} → {dest}{pos}"

    def drop(self, src, tgt) -> None:
        try:
            r = self._resolve_drop(src, tgt)
            if r[0] == "chat":
                self.file_chat(r[1], r[2])
                return
            self.ws.move(r[1], r[2], r[3])
        except ValueError as e:
            self._err(e)
            return
        self._after_tree_change(r[2])

    def file_chat(self, sid: str, node_id: str) -> None:
        v = self.views.get(sid)
        if not v or self.chat_home_error(node_id):
            return
        v.session.node = node_id
        proj = self.ws.project_of(node_id) if node_id else None
        if proj and self.ws.folders_of(proj):
            v.session.cwd = self.ws.folders_of(proj)[0]
        self._after_tree_change(node_id or None)

    # ----- other right-click menus (chat area, prompt box) -----
    async def on_click(self, event: events.Click) -> None:
        if event.button != 3:
            return
        w = event.widget
        chain = [w, *w.ancestors] if w is not None else []
        if any(isinstance(x, ContextMenu) for x in chain):
            return
        view = next((x for x in chain if isinstance(x, SessionView)), None)
        if view is None:
            return
        event.stop()
        for m in self.screen.query(ContextMenu):
            m.remove()
        sid = view.session.id
        if any(isinstance(x, PromptInput) for x in chain):
            items = [("Cut", "in-cut"), ("Copy", "in-copy"), ("Paste", "in-paste"), ("Paste image", "in-image", "ctrl+v"),
                     None, ("Select all", "in-all", "cmd+a"), ("Clear", "in-clear")]
            self.screen.mount(ContextMenu(items, ("input", sid), event.screen_x, event.screen_y))
        else:
            other_p = "Codex" if view.session.provider == "claude" else "Claude"
            items = [("Copy last reply", "log-copy-last"), ("Copy whole chat", "log-copy-all"), None,
                     ("New chat", "new-chat", "ctrl+t"),
                     (f"Switch to {other_p}", "log-provider"),
                     None, ("Clear chat", "log-clear")]
            self.screen.mount(ContextMenu(items, ("view", sid), event.screen_x, event.screen_y))

    def copy_text(self, text: str) -> None:
        try:
            subprocess.run(["pbcopy"], input=text.encode(), timeout=2)
        except Exception:
            self.copy_to_clipboard(text)
        self.notify("Copied", timeout=1.5)

    @staticmethod
    def _short(label: str, n: int = 34) -> str:
        return label if len(label) <= n else "…" + label[-(n - 1):]

    async def _view_action(self, action: str, data, x: int = 0, y: int = 0) -> None:
        v = self.views.get(data[1])
        if not v:
            return
        s = v.session
        if action == "settings":
            self.open_settings()
            return
        if action == "attach-file":
            def got(path: str) -> None:
                p = Path(os.path.expanduser(path.strip().strip("'\"")))
                p = p if p.is_absolute() else Path(v.session.cwd) / p
                if p.suffix.lower() in IMAGE_EXT and p.is_file():
                    v.prompt.post_message(PromptInput.ImagePaste([p.resolve()]))
                else:
                    self._err(ValueError(f"not an image file: {p}"))
            self.ask_name("Attach image file", got, ok="Attach", placeholder="~/Desktop/screenshot.png")
            return
        if action == "snippets":
            names = list(self.cfg.snippet_map())
            if not names:
                self.notify("No saved prompts yet — add some in Settings ▸ Prompts", timeout=3)
                return
            self.screen.mount(ContextMenu([(n, "snip:" + n) for n in names], data, x, y))
            return
        if action.startswith("snip:"):
            v.prompt.value = self.cfg.snippet_map().get(action[5:], "")
            v.prompt.focus()
            return
        if action.startswith("eff:"):
            s.effort = action[4:]
            await v.note(f"effort → {s.effort or 'default'}")
            v.refresh_status()
            self.refresh_context()
            return
        if action == "log-copy-last":
            last = next((t for r, t, *_ in reversed(s.history) if r == "assistant"), "")
            self.copy_text(last) if last else self.notify("Nothing to copy yet", timeout=2)
        elif action == "log-copy-all":
            self.copy_text("\n\n".join(f"{'You' if r == 'user' else 'Assistant'}: {t}" for r, t, *_ in s.history)
                           or "") if s.history else self.notify("Nothing to copy yet", timeout=2)
        elif action == "new-chat":
            await self.new_session(mode=s.mode)
        elif action == "log-provider":
            await v.command("/provider " + other(s.provider))
        elif action == "log-clear":
            await v.command("/clear")
        elif action.startswith("in-"):
            pr = v.prompt
            if action == "in-all":
                pr.action_select_all()
            elif action == "in-clear":
                pr.value = ""
            elif action == "in-image":
                pr.post_message(PromptInput.ImagePaste([]))
            elif action == "in-paste":
                text = await clipboard_text()
                if text.strip():
                    pr.insert(text)
                else:
                    pr.post_message(PromptInput.ImagePaste([]))
            elif action in ("in-copy", "in-cut"):
                sel = pr.selected_text
                if not sel:
                    self.notify("Select some text first", timeout=2)
                    return
                self.copy_text(sel)
                if action == "in-cut":
                    pr.delete(*sorted((pr.selection.start, pr.selection.end)))
            pr.focus()

    def _err(self, e: Exception) -> None:
        self.notify(str(e), severity="error", timeout=6)

    def _after_tree_change(self, expand: Optional[str] = None) -> None:
        if expand:
            self.collapsed.discard(expand)
        self.refresh_sidebar()
        self.refresh_context()
        save_state(self)

    def _make(self, kind: str, name: str, parent: Optional[str]) -> None:
        try:
            self.ws.create_in(kind, name, parent)
        except ValueError as e:
            self._err(e)
            return
        self._after_tree_change(parent)

    def ask_name(self, title: str, cb, value: str = "", ok: str = "Create", placeholder: str = "Name") -> None:
        self.push_screen(NameDialog(title, placeholder, value, ok), lambda r: cb(r) if r else None)

    def ask_project(self, parent: Optional[str]) -> None:
        def got(r) -> None:
            if not r:
                return
            try:
                self.ws.create_in("project", r["name"], parent, r["folders"], r["instructions"])
            except ValueError as e:
                self._err(e)
                return
            self._after_tree_change(parent)
        self.push_screen(ProjectDialog(), got)

    async def menu_action(self, action: str, data, x: int = 0, y: int = 0) -> None:
        node = self.ws.get(data[1]) if data and data[0] == "node" and data[1] else None
        nid = node["id"] if node else None
        if data and data[0] in ("view", "input"):
            await self._view_action(action, data, x, y)
            return
        if action == "tracker" and node:
            self.open_tracker(nid)
            return
        if action == "deleted":
            items = [(self._short(f"↺ {d['name']}  ·  {d['t'][5:10]}", 36), f"restore:{i}")
                     for i, d in enumerate(reversed(self.ws.deleted), 1)][:15]
            if items:
                self.screen.mount(ContextMenu(items, data, x, y))
            return
        if action.startswith("restore:"):
            try:
                n = self.ws.restore(action.split(":", 1)[1])
            except ValueError as e:
                self._err(e)
                return
            self._after_tree_change(n["parent"])
            self.notify(f"Restored {n['name']}", timeout=3)
            return
        if action == "moveto":
            if data and data[0] == "chat":
                items = [("Inbox", "mv:")] + [(self._short(self.ws.breadcrumb(n["id"])), "mv:" + n["id"])
                                             for n in self.ws.walk() if n["kind"] in ("project", "folder")]
            elif node:
                items = [(self._short(label), "mv:" + (pid or "")) for label, pid in self.ws.move_targets(nid)]
            else:
                items = []
            if not items:
                self.notify("Nowhere else to move this", timeout=3)
                return
            self.screen.mount(ContextMenu(items, data, x, y))
            return
        if action.startswith("mv:"):
            dest = action[3:]
            try:
                if data and data[0] == "chat":
                    self.file_chat(data[1], dest)
                elif node:
                    self.ws.move(nid, dest or None)
                    self._after_tree_change(dest or None)
            except ValueError as e:
                self._err(e)
            return
        if action in ("up", "down") and node:
            if self.ws.shift(nid, -1 if action == "up" else 1):
                self._after_tree_change()
            return
        if action == "reveal" and node and self.ws.folders_of(node):
            subprocess.Popen(["open", self.ws.folders_of(node)[0]])
            return
        if action == "mk-section":
            self.ask_name("New section", lambda n: self._make("section", n, None), placeholder="Section name")
        elif action == "mk-sub" and node:
            self.ask_name(f"New subsection in {node['name']}", lambda n: self._make("sub", n, nid),
                          placeholder="Subsection name")
        elif action == "mk-project":
            self.ask_project(nid if node and node["kind"] in ("section", "sub") else None)
        elif action == "mk-folder" and node:
            self.ask_name(f"New folder in {node['name']}", lambda n: self._make("folder", n, nid),
                          placeholder="Folder name")
        elif action == "chat-new":
            await self.new_session(node_id=nid)
        elif action == "edit" and node:
            def got(r) -> None:
                if not r:
                    return
                try:
                    self.ws.update_project(nid, r["name"], r["folders"], r["instructions"])
                except ValueError as e:
                    self._err(e)
                    return
                self._after_tree_change()
            self.push_screen(ProjectDialog(True, node["name"], self.ws.folders_of(node),
                                           node.get("instructions", "")), got)
        elif action == "rename" and node:
            def ren(name: str) -> None:
                if any(c["id"] != nid and c["name"].lower() == name.lower() for c in self.ws.children(node["parent"])):
                    self._err(ValueError(f"'{name}' already exists there"))
                    return
                self.ws.rename(nid, name)
                self._after_tree_change()
            self.ask_name(f"Rename {node['kind']}", ren, value=node["name"], ok="Save")
        elif action == "delete" and node:
            n_items = len(self.ws.descendants(nid))
            def confirmed(yes: Optional[bool]) -> None:
                if not yes:
                    return
                gone = self.ws.remove(nid)
                for v in self.views.values():
                    if v.session.node in gone:
                        v.session.node = ""
                self._after_tree_change()
            self.push_screen(ConfirmDialog(
                f"Delete {node['name']}?",
                f"This removes it{f' and {n_items - 1} item(s) inside it' if n_items > 1 else ''} from the sidebar. "
                "Chats filed there move to the Inbox. Your files and chat transcripts are not touched. "
                "It is saved in the history — bring it back with /restore or right-click ▸ Recently deleted."), confirmed)
        elif action.startswith("chat-") and data and data[0] == "chat" and data[1] in self.views:
            v = self.views[data[1]]
            if action == "chat-rename":
                def rn(name: str) -> None:
                    v.session.title = name
                    self.refresh_sidebar()
                    save_state(self)
                self.ask_name("Rename chat", rn, value=v.session.title, ok="Save")
            elif action == "chat-inbox":
                v.session.node = ""
                self._after_tree_change()
            elif action == "chat-close":
                await self.close_session(data[1])

    def on_tree_node_collapsed(self, ev: Tree.NodeCollapsed) -> None:
        if ev.node.data and ev.node.data[0] == "node":
            self.collapsed.add(ev.node.data[1])
            save_state(self)

    def on_tree_node_expanded(self, ev: Tree.NodeExpanded) -> None:
        if ev.node.data and ev.node.data[0] == "node":
            self.collapsed.discard(ev.node.data[1])
            save_state(self)

    # provider selection / fallback ------------------------------------------------
    def provider_order(self, s: Session) -> list[str]:
        now = time.time()
        pref = s.provider
        keys = [pref, other(pref)] if pref in CLOUD_PAIR else [pref]
        keys = [k for k in keys if PROVIDERS[k].available()]
        if not self.prefs.get("auto", True):
            return keys[:1] if pref in keys else keys
        free = [k for k in keys if self.limited.get(k, 0) <= now]
        limited = [k for k in keys if k not in free]
        return free + limited  # exhausted provider is only the last resort

    def mark_limited(self, key: str, until: float) -> None:
        self.limited[key] = until

    # context panel ----------------------------------------------------------------
    def refresh_context_light(self) -> None:
        v = self.views.get(self.active_id)
        if v and v.busy:
            self.refresh_context()

    def refresh_context(self) -> None:
        v = self.views.get(self.active_id)
        if not v:
            return
        s = v.session
        now = time.time()
        t = Text()
        h = lambda x: t.append(x + "\n", style="bold #6b6b6b")
        dim = "#8a8a8a"

        h("CONTEXT")
        prov = PROVIDERS[s.provider]
        model = s.models.get(s.provider) or prov.default_model or "default"
        t.append(f"{prov.label}\n", style=f"bold {prov.color}")
        t.append(f"{model}\n", style=dim)
        if s.effort:
            t.append(f"effort {s.effort}\n", style=dim)
        t.append(f"{'chat' if s.mode == 'chat' else 'shell'} · {s.turns} turns\n\n", style=dim)

        if s.ctx_window:
            frac = min(1.0, s.ctx_used / s.ctx_window)
            filled = int(frac * 24)
            t.append("█" * filled, style="#7ee787" if frac < 0.7 else "#e0a84a" if frac < 0.9 else "#eb6f6f")
            t.append("░" * (24 - filled) + "\n", style="#2a2a2a")
            t.append(f"{s.ctx_used:,} / {s.ctx_window:,} tokens\n", style=dim)
            t.append(f"{100 - frac * 100:.0f}% left\n", style=dim)
        else:
            t.append("window: —\n", style=dim)
        if s.cost:
            t.append(f"cost ${s.cost:.3f}\n", style=dim)
        t.append("\n")

        h("LIMITS")
        for k, p in PROVIDERS.items():
            if not p.available() or (k not in CLOUD_PAIR and k != s.provider and self.limited.get(k, 0) <= now):
                continue
            until = self.limited.get(k, 0)
            if until > now:
                t.append(f"{p.label}: limited until {reset_clock(until)}\n", style="#e0a84a")
            else:
                t.append(f"{p.label}: ready", style="#7ee787")
                info = self.rate.get(k, {}).get("unifiedWindows", {})
                if info.get("five_hour"):
                    t.append(f"  5h {info['five_hour'].get('utilization', 0) * 100:.0f}%", style=dim)
                if info.get("seven_day"):
                    t.append(f"  7d {info['seven_day'].get('utilization', 0) * 100:.0f}%", style=dim)
                t.append("\n")
        t.append(f"auto-switch {'on' if self.prefs.get('auto', True) else 'off'}"
                 f" · yolo {'on' if self.prefs.get('yolo') else 'off'}\n\n", style=dim)

        h("LOCATION")
        t.append((self.ws.breadcrumb(s.node) if s.node and self.ws.get(s.node) else "Inbox") + "\n", style=dim)
        proj = self.memory.project_of(s)
        if proj and proj.get("desc"):
            t.append(proj["desc"][:70] + "\n", style="#6b6b6b")
        t.append("\n")
        h("WORKSPACE")
        t.append(str(Path(s.cwd)).replace(str(Path.home()), "~") + "\n", style=dim)
        branch = self._git_branch(s.cwd)
        if branch:
            t.append(f"⎇ {branch}\n", style=dim)
        t.append("\n")

        st = self.memory.stats()
        h("MEMORY")
        t.append(f"{st['facts']} facts · {st['projects']} projects\n{st['chats']} chats · shared by every assistant\n\n", style=dim)

        tp = self.memory.project_of(s)
        tcount = self.memory.tracker.counts(tp)
        if sum(tcount):
            h("TICKETS")
            t.append(f"{tcount[0]} to do · {tcount[1]} doing · {tcount[2]} done\n", style=dim)
            for line in self.memory.tracker.open_summary(tp, 4):
                t.append("○ " + line[:30] + "\n", style="#6b6b6b")
            t.append("\n")

        if s.activity:
            h("ACTIVITY")
            for a in s.activity[-8:]:
                t.append("⚙ " + a[:32] + "\n", style="#6b6b6b")
            t.append("\n")
        if s.media:
            h("MEDIA")
            for m in s.media[-6:]:
                t.append("▣ " + m[:32] + "\n", style="#6b6b6b")

        self.query_one("#context", Static).update(t)
        self.query_one("#topbar", Static).update(
            Text(f"{s.title}   —   {str(Path(s.cwd)).replace(str(Path.home()), '~')}", style="#6b6b6b"))

    _git_cache: dict = {}

    def _git_branch(self, cwd: str) -> str:
        hit = self._git_cache.get(cwd)
        if hit and time.time() - hit[0] < 4:
            return hit[1]
        try:
            out = subprocess.run(["git", "-C", cwd, "branch", "--show-current"], capture_output=True,
                                 text=True, timeout=1).stdout.strip()
            if out:
                dirty = subprocess.run(["git", "-C", cwd, "status", "--porcelain"], capture_output=True,
                                       text=True, timeout=1).stdout.strip().splitlines()
                out += f" (+{len(dirty)})" if dirty else ""
        except Exception:
            out = ""
        self._git_cache[cwd] = (time.time(), out)
        return out

    # actions -----------------------------------------------------------------------
    async def action_new(self) -> None:
        await self.new_session()

    def action_cycle(self, d: int) -> None:
        ids = list(self.views)
        self.activate(ids[(ids.index(self.active_id) + d) % len(ids)])

    def action_toggle_sidebar(self) -> None:
        sb = self.query_one("#sidebar")
        sb.display = not sb.display

    def action_toggle_context(self) -> None:
        c = self.query_one("#context")
        c.display = not c.display

    def action_interrupt(self) -> None:
        scr = self.screen
        if isinstance(scr, ModalScreen):  # Esc closes the dialog instead of interrupting the chat
            for name in ("action_close", "action_cancel", "action_back"):
                fn = getattr(scr, name, None)
                if fn:
                    fn()
                    return
            return
        area = self.focused
        if isinstance(area, PromptInput) and area.vim is not None and area.vim.mode != "normal":
            pal = area.parent.parent.query_one(".palette", CommandPalette)
            if not pal.display:  # Esc leaves insert / visual mode before it interrupts anything
                area.vim.set_mode("normal")
                self.views[self.active_id].refresh_status()
                return
        if self.query_one("#chats", NavTree).cancel_drag():
            return
        v0 = self.views.get(self.active_id)
        if v0 is not None:
            pal = v0.query_one(".palette", CommandPalette)
            if pal.display:
                pal.display = False
                return
        menus = list(scr.query(ContextMenu))
        if menus:
            for m in menus:
                m.remove()
            return
        self.views[self.active_id].interrupt()

    async def on_unmount(self) -> None:
        save_state(self)


def main() -> None:
    import argparse
    ap = argparse.ArgumentParser(prog="harnesser")
    ap.add_argument("-V", "--version", action="version", version=f"Harnesser {__version__}")
    ap.add_argument("dir", nargs="?", default=os.getcwd(), help="starting directory")
    args = ap.parse_args()
    AitermApp(start_dir=str(Path(args.dir).expanduser().resolve())).run()


if __name__ == "__main__":
    main()
