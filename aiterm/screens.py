"""Full dialogs: Settings, image preview (and the tracker, further down)."""
from __future__ import annotations

import colorsys
from pathlib import Path
from typing import Optional

from PIL import Image as PILImage
from rich.text import Text
from textual import events
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.screen import ModalScreen
from textual.widgets import Button, ContentSwitcher, Input, OptionList, Select, Static, Switch, TextArea
from textual.widgets.option_list import Option

from .i18n import t
from .settings import DEFAULTS, HEX, KEYMAP, LANGUAGES, PULSES, THEMES, THINKING

try:
    from textual_image.widget import Image as TImage
except Exception:  # pragma: no cover
    TImage = None

FIXED_KEYS = """\
  esc               interrupt · close menu / dialog          enter          send
  shift+enter       new line (also ctrl+j)                   ctrl+v / cmd+v paste image or text
  /                 command palette                          !cmd  !!cmd    shell command · full-screen program
  right-click       context menus (sidebar, chats, input)    drag           move items in the sidebar
  +  (sidebar row)  new chat there                           n              new chat in the highlighted project"""

COST = {"low": "~0.4x", "medium": "1x", "high": "~1.8x", "xhigh": "~3.5x", "max": "~10.2x"}
EFFORT_NOTE = {
    "low": "Fastest and cheapest — good for quick questions and small edits.",
    "medium": "Balanced speed and depth (the default).",
    "high": "More careful reasoning for harder problems.",
    "xhigh": "~3.5x the estimated cost of medium (the default)",
    "max": "May use excessive tokens resulting in long response times or overthinking. "
           "Use sparingly for the hardest tasks. (~10.2x)",
}


class EffortScreen(ModalScreen):
    """Bottom-sheet slider: ←/→ pick a level. Enter saves it as the default, s uses it for this chat only."""
    BINDINGS = [
        Binding("left", "move(-1)", "Lower", priority=True),
        Binding("right", "move(1)", "Higher", priority=True),
        Binding("h", "move(-1)", show=False),
        Binding("l", "move(1)", show=False),
        Binding("enter", "save", "Save", priority=True),
        Binding("s", "session", "This chat only", priority=True),
        Binding("escape", "cancel", "Cancel", priority=True),
    ]

    def __init__(self, levels: list[str], current: str, lang: str = "en") -> None:
        super().__init__()
        self.levels = levels
        self.idx = levels.index(current) if current in levels else levels.index("medium") if "medium" in levels else 0
        self.lang = lang
        self._tick = 0

    def compose(self) -> ComposeResult:
        with Vertical(id="effort-sheet"):
            yield Static("Effort", id="ef-title")
            yield Static("", id="ef-scale")
            yield Static("", id="ef-note")
            yield Static("←/→ to adjust  ·  s to use this chat only  ·  Enter to save as default  ·  Esc to cancel",
                         id="ef-hint")

    def on_mount(self) -> None:
        self.set_interval(0.1, self._anim)
        self._draw()

    def _anim(self) -> None:
        self._tick += 1
        if self.levels[self.idx] == "max":
            self._draw()

    def _draw(self) -> None:
        W = 44
        n = len(self.levels)
        xs = [round(i * (W - 1) / (n - 1)) for i in range(n)]
        cur = self.levels[self.idx]
        head = Text()
        head.append(t(self.lang, "faster"), style="bold #e8e8e8")
        head.append(" " * (W - len(t(self.lang, "faster")) - len(t(self.lang, "smarter"))))
        head.append(t(self.lang, "smarter"), style="bold #e8e8e8")
        line = Text("─" * W, style="#7a7a7a")
        mark = Text((" " * xs[self.idx] + "▲").ljust(W), style="bold #ffffff")
        labels = Text()
        pos = 0
        for i, lv in enumerate(self.levels):
            start = max(pos, xs[i] - len(lv) // 2)
            labels.append(" " * (start - pos))
            if i == self.idx:
                if lv == "max":
                    labels.append(lv, style="bold " + _hex(*colorsys.hsv_to_rgb((self._tick * 0.03) % 1, 0.55, 1.0)))
                elif lv == "xhigh":
                    labels.append(lv, style="bold #a78bfa")
                else:
                    labels.append(lv, style="bold #ffffff")
            else:
                labels.append(lv, style="#8a8a8a")
            pos = start + len(lv)
        labels.append(" " * max(0, W - pos))
        t_ = Text("\n").join([head, line, mark, labels])
        self.query_one("#ef-scale", Static).update(t_)
        self.query_one("#ef-note", Static).update(
            Text(EFFORT_NOTE.get(cur, ""), style="#c9a7ff" if cur in ("xhigh", "max") else "#9a9a9a"))

    def action_move(self, d: int) -> None:
        self.idx = max(0, min(len(self.levels) - 1, self.idx + d))
        self._draw()

    def action_save(self) -> None:
        self.dismiss(("save", self.levels[self.idx]))

    def action_session(self) -> None:
        self.dismiss(("session", self.levels[self.idx]))

    def action_cancel(self) -> None:
        self.dismiss(None)


def _hex(r: float, g: float, b: float) -> str:
    return "#%02x%02x%02x" % (int(r * 255), int(g * 255), int(b * 255))


def _row(title: str, desc: str, *controls, tall: bool = False) -> Horizontal:
    """One settings row: title + description on the left, control(s) on the right."""
    left = Vertical(Static(title, classes="st"), *([Static(desc, classes="sd")] if desc else []), classes="slabel")
    return Horizontal(left, Horizontal(*controls, classes="sctl"), classes="srow" + (" tall" if tall else ""))


class KeyButton(Button):
    """Shows a key combo; click, then press the new combo."""

    def __init__(self, action: str, key: str) -> None:
        super().__init__(key, id=f"key-{action}", classes="keybtn")
        self.action_name = action
        self.key_value = key


class SettingsScreen(ModalScreen):
    """Two-pane settings. Dismisses with a dict of changes, or None."""
    BINDINGS = [Binding("escape", "cancel", "Cancel", priority=True)]
    PAGES = [("general", "General", "◆"), ("appearance", "Appearance", "◐"), ("prompts", "Prompts", "✎"),
             ("keys", "Keybinds", "⌘"), ("models", "Models", "◇"), ("shell", "Editor & shell", "▮"),
             ("memory", "Memory", "◈"), ("about", "About", "ⓘ")]

    def __init__(self, settings, prefs: dict, providers: list[str], info: Optional[dict] = None) -> None:
        super().__init__()
        self.st, self.prefs, self.providers = settings, prefs, providers
        self.info = info or {}
        self.keys: dict[str, str] = {a: settings.key(a) for a in KEYMAP}
        self.capturing: Optional[str] = None

    # ---- layout ------------------------------------------------------------------
    def compose(self) -> ComposeResult:
        st = self.st
        with Vertical(classes="dialog wide settings"):
            yield Static(t(st["language"], "settings"), classes="dlg-title")
            with Horizontal(id="s-body"):
                yield OptionList(*[Option(f" {ic}  {name}", id=pid) for pid, name, ic in self.PAGES], id="s-nav")
                with ContentSwitcher(initial="pg-general", id="s-pages"):
                    yield from self._pages()
            yield Static("", id="err", classes="dlg-err")
            with Horizontal(classes="dlg-buttons"):
                yield Button("Reset appearance", id="reset")
                yield Button(t(st["language"], "cancel"), id="cancel")
                yield Button(t(st["language"], "save"), id="ok", variant="primary")

    def _pages(self):
        st = self.st
        # -- general
        yield VerticalScroll(
            Static("GENERAL", classes="sh"),
            _row("Language", "Interface language. Claude and Codex are also asked to answer in it.",
                 Select([(n, c) for c, n in LANGUAGES.items()], value=st["language"], allow_blank=False, id="language")),
            _row("Default provider", "Which assistant a new chat starts with.",
                 Select([("First available", "")] + [(self.info.get("labels", {}).get(p, p), p) for p in self.providers],
                        value=st["default_provider"] or "", allow_blank=False, id="default_provider")),
            _row("Default effort", "Reasoning effort for new chats (change it any time with /effort).",
                 Select([("Default", "")] + [(e, e) for e in ("low", "medium", "high", "xhigh", "max")],
                        value=st["default_effort"] or "", allow_blank=False, id="default_effort")),
            Static("BEHAVIOUR", classes="sh"),
            _row("Auto-switch provider", "Move to the other assistant when one runs out of usage.",
                 Switch(bool(self.prefs.get("auto", True)), id="auto")),
            _row("YOLO mode", "Skip permission prompts and the sandbox for tool use. Powerful — use with care.",
                 Switch(bool(self.prefs.get("yolo", False)), id="yolo")),
            _row("Bell when done", "Ring the terminal bell when a long answer finishes.",
                 Switch(bool(st["bell"]), id="bell")),
            id="pg-general", classes="spage")
        # -- appearance
        yield VerticalScroll(
            Static("THEME", classes="sh"),
            _row("Colour theme", "The whole interface re-colours when you save.",
                 Select([(n.title(), n) for n in THEMES], value=st["theme"], allow_blank=False, id="theme")),
            _row("Accent colour", "Focus and highlights (#rrggbb).",
                 Input(st["accent"], placeholder="#d97757", id="accent", classes="dlg-input")),
            _row("Working pulse", "The dot that pulses on chats and projects while the AI works.",
                 Select([(n, c) for n, c in PULSES.items()],
                        value=st["pulse"] if st["pulse"] in PULSES.values() else Select.BLANK,
                        prompt="Custom", id="pulse-preset"),
                 Input(st["pulse"], placeholder="#4a9dff", id="pulse", classes="dlg-input")),
            Static("MOTION", classes="sh"),
            _row("Thinking animation", "What shows while the AI is working.",
                 Select([(n, k) for k, n in THINKING.items()], value=st["thinking"], allow_blank=False, id="thinking")),
            _row("Animated input box", "The whole box glows on xhigh effort and cycles colours on max.",
                 Switch(bool(st["animate_input"]), id="animate_input")),
            _row("Usage bars", "Session and weekly limit bars above the input box.",
                 Switch(bool(st["show_limits"]), id="show_limits")),
            Static("LAYOUT", classes="sh"),
            _row("Sidebar width", "Columns, 22–60.", Input(str(st["sidebar_width"]), id="sidebar_width", classes="dlg-input num")),
            _row("Context panel width", "Columns, 26–70.", Input(str(st["context_width"]), id="context_width", classes="dlg-input num")),
            _row("Corner logo", "", Switch(bool(st["show_logo"]), id="show_logo")),
            _row("Context panel", "", Switch(bool(st["show_context"]), id="show_context")),
            id="pg-appearance", classes="spage")
        # -- prompts
        yield VerticalScroll(
            Static("STANDING INSTRUCTIONS", classes="sh"),
            Static("Sent with every chat to both Claude and Codex (8,000 characters max).", classes="sd pad"),
            TextArea(st["instructions"], id="instructions", soft_wrap=True),
            Static("SAVED PROMPTS", classes="sh"),
            Static("One block per prompt:  ## name  then the text. Insert with /p name or the + button.", classes="sd pad"),
            TextArea(st["snippets"], id="snippets", soft_wrap=True),
            id="pg-prompts", classes="spage")
        # -- keybinds
        rows = [Static("KEYBINDS", classes="sh"),
                Static("Click a key, then press the new combination. Esc cancels.", classes="sd pad")]
        for act, (_, label) in KEYMAP.items():
            rows.append(_row(label, "", KeyButton(act, self.keys[act])))
        rows += [Static("FIXED", classes="sh"), Static(FIXED_KEYS, classes="keys")]
        yield VerticalScroll(*rows, id="pg-keys", classes="spage")
        # -- models
        yield VerticalScroll(
            Static("FOUND ON THIS COMPUTER", classes="sh"),
            Static(self.info.get("found", ""), classes="keys"),
            _row("Hidden providers", "Keys to leave out of the model picker, comma separated (e.g. qwen, gemini).",
                 Input(st["hidden_providers"], id="hidden_providers", classes="dlg-input")),
            _row("Recent models", "How many recently used models the picker shows first (0–10).",
                 Input(str(st["recent_count"]), id="recent_count", classes="dlg-input num")),
            Static("LOCAL MODELS", classes="sh"),
            _row("Context size", "Tokens for Ollama and llama.cpp. Bigger needs more memory.",
                 Input(str(st["local_ctx"]), id="local_ctx", classes="dlg-input num")),
            _row("Temperature", "0 = predictable, 1+ = creative.",
                 Input(str(st["temperature"]), id="temperature", classes="dlg-input num")),
            _row("Ollama address", "", Input(st["ollama_url"], id="ollama_url", classes="dlg-input")),
            _row("LM Studio address", "", Input(st["lmstudio_url"], id="lmstudio_url", classes="dlg-input")),
            _row("llama-server address", "Empty: Harnesser starts one for the model you pick.",
                 Input(st["llamacpp_url"], placeholder="(automatic)", id="llamacpp_url", classes="dlg-input")),
            id="pg-models", classes="spage")
        # -- editor & shell
        yield VerticalScroll(
            Static("EDITOR", classes="sh"),
            _row("Vim keys", "Normal / insert / visual modes in the input box. Your own maps: /vim edit (init.lua).",
                 Switch(bool(st["vim"]), id="vim")),
            _row("Show tool activity", "The ⚙ lines while an assistant works.",
                 Switch(bool(st["show_tools"]), id="show_tools")),
            _row("Confirm before quitting", "Press the quit key twice.",
                 Switch(bool(st["confirm_quit"]), id="confirm_quit")),
            Static("SHELL & PANES", classes="sh"),
            _row("Interactive ! commands", "Load your shell config, so aliases and PATH work.",
                 Switch(bool(st["shell_interactive"]), id="shell_interactive")),
            _row("Terminal shell", "Program for terminal panes. Empty = your login shell.",
                 Input(st["terminal_shell"], placeholder="$SHELL", id="terminal_shell", classes="dlg-input")),
            _row("Hide context panel when split", "Gives the panes more room.",
                 Switch(bool(st["split_hides_context"]), id="split_hides_context")),
            id="pg-shell", classes="spage")
        # -- memory
        yield VerticalScroll(
            Static("SHARED MEMORY", classes="sh"),
            _row("Share memory with Claude and Codex", "Facts, projects, tickets and recent chats go into every briefing.",
                 Switch(bool(st["memory"]), id="memory")),
            Static(self.info.get("memory", ""), classes="sd pad"),
            _row("Memory folder", "Plain markdown — both assistants can read and edit it.",
                 Button("Open in Finder", id="open-memory")),
            id="pg-memory", classes="spage")
        # -- about
        yield VerticalScroll(
            Static("ABOUT", classes="sh"),
            Static(self.info.get("about", "Harnesser"), classes="keys"),
            id="pg-about", classes="spage")

    def on_mount(self) -> None:
        nav = self.query_one("#s-nav", OptionList)
        nav.highlighted = 0
        nav.focus()

    # ---- interaction -------------------------------------------------------------
    def on_option_list_option_highlighted(self, ev: OptionList.OptionHighlighted) -> None:
        if ev.option_list.id == "s-nav" and ev.option.id:
            self.query_one("#s-pages", ContentSwitcher).current = "pg-" + ev.option.id

    def on_select_changed(self, ev: Select.Changed) -> None:
        if ev.select.id == "pulse-preset" and isinstance(ev.value, str):
            self.query_one("#pulse", Input).value = ev.value

    def on_button_pressed(self, ev: Button.Pressed) -> None:
        bid = ev.button.id or ""
        if isinstance(ev.button, KeyButton):
            ev.stop()
            self.capturing = ev.button.action_name
            ev.button.label = "press a key…"
            ev.button.add_class("capturing")
            self.query_one("#err", Static).update("")
        elif bid == "cancel":
            self.dismiss(None)
        elif bid == "open-memory":
            self.info.get("open_memory", lambda: None)()
        elif bid == "reset":
            self.query_one("#theme", Select).value = DEFAULTS["theme"]
            self.query_one("#pulse", Input).value = DEFAULTS["pulse"]
            self.query_one("#accent", Input).value = DEFAULTS["accent"]
            self.query_one("#sidebar_width", Input).value = str(DEFAULTS["sidebar_width"])
            self.query_one("#context_width", Input).value = str(DEFAULTS["context_width"])
        elif bid == "ok":
            self._save()

    def on_key(self, ev: events.Key) -> None:
        if not self.capturing:
            return
        ev.stop()
        ev.prevent_default()
        act, key = self.capturing, ev.key
        btn = self.query_one(f"#key-{act}", KeyButton)
        err = self.query_one("#err", Static)
        self.capturing = None
        btn.remove_class("capturing")
        if key == "escape":
            btn.label = self.keys[act]
            return
        if "+" not in key and not (key.startswith("f") and key[1:].isdigit()):
            err.update(f"Use a combination like ctrl+k or alt+j, or an F-key ({key} alone would break typing)")
            btn.label = self.keys[act]
            return
        clash = next((KEYMAP[a][1] for a, k in self.keys.items() if k == key and a != act), None)
        if clash:
            err.update(f"{key} is already used for “{clash}”")
            btn.label = self.keys[act]
            return
        self.keys[act] = key
        btn.label = key

    def _save(self) -> None:
        err = self.query_one("#err", Static)
        out: dict = {}
        for key in ("pulse", "accent"):
            v = self.query_one(f"#{key}", Input).value.strip()
            if not HEX.match(v):
                err.update(f"{key} colour must look like #4a9dff")
                return
            out[key] = v
        for key, lo, hi in (("sidebar_width", 22, 60), ("context_width", 26, 70)):
            try:
                out[key] = max(lo, min(hi, int(self.query_one(f"#{key}", Input).value)))
            except ValueError:
                err.update(f"{key.replace('_', ' ')} must be a number")
                return
        for key in ("theme", "language", "thinking"):
            out[key] = self.query_one(f"#{key}", Select).value
        for key in ("show_logo", "show_context", "memory", "animate_input", "show_limits", "bell",
                    "vim", "show_tools", "confirm_quit", "shell_interactive", "split_hides_context"):
            out[key] = self.query_one(f"#{key}", Switch).value
        for key in ("hidden_providers", "ollama_url", "lmstudio_url", "llamacpp_url", "terminal_shell"):
            out[key] = self.query_one(f"#{key}", Input).value.strip()
        for key, lo, hi, kind in (("recent_count", 0, 10, int), ("local_ctx", 1024, 1_000_000, int),
                                  ("temperature", 0.0, 2.0, float)):
            try:
                out[key] = max(lo, min(hi, kind(self.query_one(f"#{key}", Input).value)))
            except ValueError:
                err.update(f"{key.replace('_', ' ')} must be a number")
                return
        out["instructions"] = self.query_one("#instructions", TextArea).text[:8000]
        out["snippets"] = self.query_one("#snippets", TextArea).text
        out["default_provider"] = self.query_one("#default_provider", Select).value or ""
        out["default_effort"] = self.query_one("#default_effort", Select).value or ""
        out["keys"] = {a: k for a, k in self.keys.items() if k != KEYMAP[a][0]}
        out["_prefs"] = {"auto": self.query_one("#auto", Switch).value, "yolo": self.query_one("#yolo", Switch).value}
        self.dismiss(out)

    def action_cancel(self) -> None:
        if self.capturing:  # Esc while capturing is handled in on_key
            return
        self.dismiss(None)


class ModelPicker(ModalScreen):
    """Type to filter every model on this machine. Dismisses with an option id, or None."""
    BINDINGS = [Binding("escape", "cancel", "Close", priority=True)]

    def __init__(self, rows: list, current: str = "") -> None:
        super().__init__()
        self.rows, self.current = rows, current  # (group, option_id, label)

    def compose(self) -> ComposeResult:
        with Vertical(id="picker"):
            yield Input(placeholder="search models…", id="pk-q")
            yield OptionList(id="pk-list")
            yield Static("↑↓ move · enter choose · esc close", id="pk-hint")

    def on_mount(self) -> None:
        self._fill("")
        self.query_one("#pk-q", Input).focus()

    def _fill(self, q: str) -> None:
        ol = self.query_one("#pk-list", OptionList)
        ol.clear_options()
        words, group, first, cur = q.lower().split(), None, None, None
        for g, oid, label in self.rows:
            if not all(w in f"{g} {label}".lower() for w in words):
                continue
            if g != group:
                group = g
                ol.add_option(Option(Text(g.upper(), style="bold #6b6b6b"), disabled=True))
            on = oid == self.current
            ol.add_option(Option(Text(("✓ " if on else "  ") + label), id=f"{ol.option_count}|{oid}"))
            first = ol.option_count - 1 if first is None else first
            cur = ol.option_count - 1 if on and cur is None else cur
        ol.highlighted = cur if cur is not None and not words else first

    def on_input_changed(self, ev: Input.Changed) -> None:
        self._fill(ev.value)

    def on_key(self, ev: events.Key) -> None:
        if ev.key in ("up", "down"):
            ev.stop()
            ev.prevent_default()
            ol = self.query_one("#pk-list", OptionList)
            ol.action_cursor_up() if ev.key == "up" else ol.action_cursor_down()

    def on_input_submitted(self, ev: Input.Submitted) -> None:
        opt = self.query_one("#pk-list", OptionList).highlighted_option
        if opt is not None and opt.id:
            self.dismiss(opt.id.split("|", 1)[1])

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        if ev.option.id:
            self.dismiss(ev.option.id.split("|", 1)[1])

    def action_cancel(self) -> None:
        self.dismiss(None)


class ImagePreview(ModalScreen):
    """Big view of an attached image so you can actually read it. Click / esc closes."""
    BINDINGS = [Binding("escape", "close", "Close", priority=True)]

    def __init__(self, path: Path) -> None:
        super().__init__()
        self.path = path

    def compose(self) -> ComposeResult:
        with Vertical(classes="preview"):
            if TImage is not None:
                yield TImage(str(self.path), id="big")
            yield Static(Text(f"{self.path.name}   —   click or press esc to close", style="#8a8a8a"), classes="caption")

    def on_mount(self) -> None:
        if TImage is None:
            return
        try:
            from textual_image._terminal import get_cell_size
            cw, ch = get_cell_size()
        except Exception:
            cw, ch = 10, 20
        try:
            w, h = PILImage.open(self.path).size
        except Exception:
            return
        sw, sh = self.app.size
        max_c, max_r = max(20, sw - 8), max(6, sh - 6)
        scale = min(max_c / (w / cw), max_r / (h / ch))
        big = self.query_one("#big")
        big.styles.width = max(4, int(w / cw * scale))
        big.styles.height = max(2, int(h / ch * scale))

    def on_click(self, ev: events.Click) -> None:
        self.dismiss(None)

    def action_close(self) -> None:
        self.dismiss(None)


# ====================================================================== tracker ======
from .dialogs import ContextMenu, NameDialog  # noqa: E402
from .tracker import ORDER, PRIOS, PROJECT_STATUSES, Ticket, bar  # noqa: E402
from textual.widgets import OptionList  # noqa: E402
from textual.widgets.option_list import Option  # noqa: E402

STATUS_DOT = {"active": "#4ade80", "paused": "#fbbf24", "done": "#7a8aa0", "idea": "#a78bfa"}
PRIO_MARK = {"high": ("▲", "#f87171"), "med": (" ", "#6b6b6b"), "low": ("▽", "#6b7a99")}
COL_LABEL = {"todo": "TO DO", "doing": "IN PROGRESS", "done": "DONE"}


class TrackerScreen(ModalScreen):
    """Projects on the left (status + progress), a To do / In progress / Done board on the right."""
    BINDINGS = [
        Binding("escape", "close", "Close", priority=True),
        Binding("]", "ticket_forward", "Advance"), Binding("[", "ticket_back", "Back"),
        Binding("e", "edit", "Edit"), Binding("d", "delete", "Delete"), Binding("p", "prio", "Priority"),
        Binding("n", "focus_add", "New"),
    ]

    def __init__(self, ws, tracker, start_project: Optional[str] = None) -> None:
        super().__init__()
        self.ws, self.tr = ws, tracker
        self.projects: list[Optional[dict]] = [None]
        self.cur: Optional[dict] = None
        self.sel: Optional[int] = None
        self._loading = False
        self._start = start_project

    # ---- layout ---------------------------------------------------------------------
    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog tracker"):
            with Horizontal(classes="tr-head"):
                yield Static("Tracker", classes="dlg-title")
                yield Static("", id="tr-sub")
                yield Button("✕", id="tr-close", classes="dlg-x")
            with Horizontal(classes="tr-body"):
                with Vertical(id="tr-left"):
                    yield Static("PROJECTS", classes="dlg-label")
                    yield OptionList(id="tr-projects")
                with Vertical(id="tr-right"):
                    with Horizontal(classes="tr-titlebar"):
                        yield Static("", id="tr-title")
                        yield Button("", id="tr-status")
                    yield Static("", id="tr-progress")
                    with Horizontal(id="tr-cols"):
                        for key in ORDER:
                            with Vertical(classes="tr-col"):
                                yield Static(COL_LABEL[key], id=f"h-{key}", classes="tr-colhead")
                                yield OptionList(id=f"col-{key}", classes="tr-list")
                    with Horizontal(classes="tr-actions"):
                        yield Button("← Back", id="a-back")
                        yield Button("Advance →", id="a-adv")
                        yield Button("Priority", id="a-prio")
                        yield Button("Edit", id="a-edit")
                        yield Button("Delete", id="a-del")
                    yield Input(placeholder="Add a ticket — Enter to add  (start with ! for high priority)",
                                id="tr-add", classes="dlg-input")
            yield Static("click a ticket to select · right-click for more · ] advance · [ back · p priority · e edit · "
                         "d delete · n new · esc close", classes="dlg-note")

    async def on_mount(self) -> None:
        self.projects = [None] + [n for n in self.ws.walk() if n["kind"] == "project"]
        self.cur = self.projects[0]
        if self._start:
            for p in self.projects:
                if p and p["id"] == self._start:
                    self.cur = p
        self.fill_projects()
        self.fill_board()
        self.query_one("#tr-add", Input).focus()

    # ---- data -> widgets --------------------------------------------------------------
    def _idx(self) -> int:
        return next((i for i, p in enumerate(self.projects) if p is self.cur or (p and self.cur and p["id"] == self.cur["id"])), 0)

    def fill_projects(self) -> None:
        self._loading = True
        ol = self.query_one("#tr-projects", OptionList)
        ol.clear_options()
        for i, p in enumerate(self.projects):
            todo, doing, done = self.tr.counts(p)
            total = todo + doing + done
            st = (p or {}).get("status", "active") if p else "active"
            t = Text()
            t.append("● ", style=STATUS_DOT.get(st, "#888") if p else "#6b6b6b")
            t.append((p["name"] if p else "General")[:16].ljust(16))
            t.append(f" {done}/{total}".ljust(7), style="#8a8a8a")
            t.append(bar(done / total if total else 0, 6), style="#4ade80" if total and done == total else "#4a9dff")
            ol.add_option(Option(t, id=str(i)))
        ol.highlighted = self._idx()
        self._loading = False

    def fill_board(self, keep: Optional[int] = None) -> None:
        self._loading = True
        p = self.cur
        ts = self.tr.load(p)
        name = "General" if not p else p["name"]
        crumb = "tickets that aren't tied to a project" if not p else self.ws.breadcrumb(p["id"])
        self.query_one("#tr-title", Static).update(Text(name, style="bold #ffffff"))
        self.query_one("#tr-sub", Static).update(Text(crumb, style="#6b6b6b"))
        stb = self.query_one("#tr-status", Button)
        stb.display = bool(p)
        if p:
            st = p.get("status", "active")
            stb.label = Text.assemble(("● ", STATUS_DOT.get(st, "#888")), (st, "bold"))
        done = sum(t.status == "done" for t in ts)
        doing = sum(t.status == "doing" for t in ts)
        frac = done / len(ts) if ts else 0
        self.query_one("#tr-progress", Static).update(Text.assemble(
            (bar(frac, 30), "#4ade80" if ts and done == len(ts) else "#4a9dff"),
            (f"  {frac * 100:.0f}%", "bold"),
            (f"   {done} of {len(ts)} done" + (f" · {doing} in progress" if doing else ""), "#8a8a8a")))
        for key in ORDER:
            col = [t for t in ts if t.status == key]
            self.query_one(f"#h-{key}", Static).update(Text.assemble((COL_LABEL[key], "bold #8a8a8a"), (f"  {len(col)}", "#5a5a5a")))
            ol = self.query_one(f"#col-{key}", OptionList)
            ol.clear_options()
            for t in col:
                mark, colr = PRIO_MARK[t.prio]
                row = Text.assemble((mark + " ", colr), (t.key + " ", "#6b6b6b"),
                                    (t.title, "#7a7a7a strike" if key == "done" else "#e6e6e6"))
                ol.add_option(Option(row, id=str(t.id)))
            if keep is not None:
                for i, t in enumerate(col):
                    if t.id == keep:
                        ol.highlighted = i
        self.sel = keep
        self._loading = False

    # ---- events ------------------------------------------------------------------------
    def on_option_list_option_highlighted(self, ev: OptionList.OptionHighlighted) -> None:
        if self._loading or ev.option_id is None:
            return
        lid = ev.option_list.id or ""
        if lid == "tr-projects":
            i = int(ev.option_id)
            if self.projects[i] is not self.cur:
                self.cur, self.sel = self.projects[i], None
                self.fill_board()
        elif lid.startswith("col-"):
            self.sel = int(ev.option_id)

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        ev.stop()
        self.on_option_list_option_highlighted(ev)  # type: ignore[arg-type]

    async def on_button_pressed(self, ev: Button.Pressed) -> None:
        ev.stop()
        bid = ev.button.id
        if bid == "tr-close":
            self.dismiss(None)
        elif bid == "tr-status" and self.cur:
            cur = self.cur.get("status", "active")
            nxt = PROJECT_STATUSES[(PROJECT_STATUSES.index(cur) + 1) % len(PROJECT_STATUSES)]
            self.ws.set_status(self.cur["id"], nxt)
            self.fill_projects()
            self.fill_board(self.sel)
        elif bid == "a-adv":
            self.action_ticket_forward()
        elif bid == "a-back":
            self.action_ticket_back()
        elif bid == "a-prio":
            self.action_prio()
        elif bid == "a-edit":
            self.action_edit()
        elif bid == "a-del":
            self.action_delete()

    def on_input_submitted(self, ev: Input.Submitted) -> None:
        ev.stop()
        text = ev.value.strip()
        if not text:
            return
        prio = "med"
        if text.startswith("!"):
            prio, text = "high", text.lstrip("! ").strip()
        try:
            t = self.tr.add(self.cur, text, prio)
        except ValueError:
            return
        ev.input.value = ""
        self.fill_projects()
        self.fill_board(t.id)

    def on_click(self, event: events.Click) -> None:
        if event.button != 3:
            return
        w = event.widget
        if not isinstance(w, OptionList) or not (w.id or "").startswith("col-"):
            return
        idx = int(event.y + w.scroll_offset.y)
        if not 0 <= idx < w.option_count:
            return
        event.stop()
        tid = int(w.get_option_at_index(idx).id)
        w.highlighted = idx
        self.sel = tid
        t = next((x for x in self.tr.load(self.cur) if x.id == tid), None)
        if t is None:
            return
        items = [(f"Move to {COL_LABEL[s].title()}", f"st:{s}") for s in ORDER if s != t.status] + [None] + \
                [(("✓ " if t.prio == p else "  ") + f"Priority · {p}", f"pr:{p}") for p in PRIOS] + \
                [None, ("Edit…", "edit"), ("Delete", "del")]
        for m in self.query(ContextMenu):
            m.remove()
        self.mount(ContextMenu(items, tid, event.screen_x, event.screen_y, handler=self.ticket_menu))

    async def ticket_menu(self, action: str, tid: int) -> None:
        self.sel = tid
        if action.startswith("st:"):
            self.tr.update(self.cur, tid, status=action[3:])
            self.refresh_all(tid)
        elif action.startswith("pr:"):
            self.tr.update(self.cur, tid, prio=action[3:])
            self.refresh_all(tid)
        elif action == "edit":
            self.action_edit()
        elif action == "del":
            self.action_delete()

    # ---- actions -----------------------------------------------------------------------
    def refresh_all(self, keep: Optional[int] = None) -> None:
        self.fill_projects()
        self.fill_board(keep)

    def _need(self) -> Optional[Ticket]:
        t = next((x for x in self.tr.load(self.cur) if x.id == self.sel), None)
        if t is None:
            self.app.notify("Select a ticket first", timeout=2)
        return t

    def action_ticket_forward(self) -> None:
        if (t := self._need()):
            self.tr.shift(self.cur, t.id, +1)
            self.refresh_all(t.id)

    def action_ticket_back(self) -> None:
        if (t := self._need()):
            self.tr.shift(self.cur, t.id, -1)
            self.refresh_all(t.id)

    def action_prio(self) -> None:
        if (t := self._need()):
            self.tr.update(self.cur, t.id, prio=PRIOS[(PRIOS.index(t.prio) + 1) % len(PRIOS)])
            self.refresh_all(t.id)

    def action_edit(self) -> None:
        if (t := self._need()):
            def got(title: Optional[str]) -> None:
                if title:
                    self.tr.update(self.cur, t.id, title=title)
                    self.refresh_all(t.id)
            self.app.push_screen(NameDialog(f"Edit {t.key}", "Ticket title", t.title, "Save"), got)

    def action_delete(self) -> None:
        if (t := self._need()):
            self.tr.delete(self.cur, t.id)
            self.sel = None
            self.refresh_all()

    def action_focus_add(self) -> None:
        self.query_one("#tr-add", Input).focus()

    def action_close(self) -> None:
        self.dismiss(None)
