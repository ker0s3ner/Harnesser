"""Modal dialogs and the right-click menu for the sidebar."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from rich.text import Text
from textual import events
from textual.app import ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.suggester import Suggester
from textual.widgets import Button, Input, OptionList, Static, TextArea
from textual.widgets.option_list import Option

MAX_INSTRUCTIONS = 8000


def expand(raw: str) -> Path:
    """~ expands; a relative path is taken relative to your home folder."""
    p = Path(os.path.expanduser(raw.strip()))
    return p if p.is_absolute() else Path.home() / p


def dir_candidates(value: str) -> tuple[str, list[str]]:
    """-> (typed directory part incl. trailing slash, sorted matching sub-directory names)."""
    head, slash, frag = value.rpartition("/")
    base_str = head + slash                      # exactly as typed, e.g. "Documents/"
    folder = expand(base_str) if base_str else Path.home()
    try:
        names = sorted(p.name for p in folder.iterdir() if p.is_dir())
    except OSError:
        return base_str, []
    show_hidden = frag.startswith(".")
    low = frag.lower()
    return base_str, [n for n in names if n.lower().startswith(low) and (show_hidden or not n.startswith("."))]


class DirSuggester(Suggester):
    """Greyed-out inline hint (→ accepts) for the first matching directory."""

    def __init__(self) -> None:
        super().__init__(use_cache=False, case_sensitive=True)

    async def get_suggestion(self, value: str) -> Optional[str]:
        if not value:
            return None
        base, cands = dir_candidates(value)
        frag = value[len(base):]
        if cands and (frag or value.endswith("/")):
            return base + cands[0] + "/"
        return None


class FolderInput(Input):
    """Path field: Tab completes (shell style), repeated Tab cycles through matches, shows the options."""

    def __init__(self, **kw) -> None:
        super().__init__(suggester=DirSuggester(), **kw)
        self._cycle: Optional[tuple[str, list[str], int]] = None

    def _show(self, cands: list[str], idx: int = -1) -> None:
        try:
            box = self.screen.query_one("#cands", Static)
        except Exception:
            return
        if not cands:
            box.update("")
            return
        shown = cands[:10]
        t = Text()
        for i, c in enumerate(shown):
            t.append(c + "/", style="bold #f0f0f0 on #2e2e2e" if i == idx else "#9a9a9a")
            t.append("   ")
        if len(cands) > len(shown):
            t.append(f"+{len(cands) - len(shown)} more", style="#6b6b6b")
        box.update(t)

    def complete(self, backwards: bool = False) -> bool:
        v = self.value
        if self._cycle:                                   # continue cycling through matches
            base, cands, idx = self._cycle
            if v == base + cands[idx] + "/":
                idx = (idx + (-1 if backwards else 1)) % len(cands)
                self._cycle = (base, cands, idx)
                self.value = base + cands[idx] + "/"
                self.cursor_position = len(self.value)
                self._show(cands, idx)
                return True
        base, cands = dir_candidates(v)
        frag = v[len(base):]
        if not cands:
            self._cycle = None
            self._show([])
            return False
        if len(cands) == 1:
            self.value = base + cands[0] + "/"
            self._cycle = None
            self._show([])
        else:
            common = os.path.commonprefix([c.lower() for c in cands])
            if len(common) > len(frag):                   # extend to the shared prefix first
                self.value = base + cands[0][:len(common)]
                self._cycle = None
                self._show(cands)
            else:                                         # nothing to extend: start cycling
                self.value = base + cands[0] + "/"
                self._cycle = (base, cands, 0)
                self._show(cands, 0)
        self.cursor_position = len(self.value)
        return True

    async def _on_key(self, event: events.Key) -> None:
        if event.key in ("tab", "shift+tab") and self.value.strip():
            event.stop()
            event.prevent_default()
            self.complete(backwards=event.key == "shift+tab")
            return
        await super()._on_key(event)

    def on_input_changed(self, ev: Input.Changed) -> None:
        if self._cycle:
            base, cands, idx = self._cycle
            if self.value != base + cands[idx] + "/":
                self._cycle = None
                self._show([])


class NameDialog(ModalScreen):
    """One text field. Dismisses with the string, or None when cancelled."""
    BINDINGS = [("escape", "cancel", "Cancel")]

    def __init__(self, title: str, placeholder: str = "Name", value: str = "", ok: str = "Create") -> None:
        super().__init__()
        self.title_text, self.placeholder, self.value, self.ok = title, placeholder, value, ok

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Static(self.title_text, classes="dlg-title")
            yield Input(self.value, placeholder=self.placeholder, id="name", classes="dlg-input")
            yield Static("", id="err", classes="dlg-err")
            with Horizontal(classes="dlg-buttons"):
                yield Button("Cancel", id="cancel")
                yield Button(self.ok, id="ok", variant="primary")

    def on_mount(self) -> None:
        self.query_one("#name", Input).focus()

    def on_input_submitted(self, ev: Input.Submitted) -> None:
        self._submit()

    def on_button_pressed(self, ev: Button.Pressed) -> None:
        self._submit() if ev.button.id == "ok" else self.dismiss(None)

    def _submit(self) -> None:
        v = self.query_one("#name", Input).value.strip()
        if not v:
            self.query_one("#err", Static).update("Enter a name")
            return
        self.dismiss(v)

    def action_cancel(self) -> None:
        self.dismiss(None)


class ConfirmDialog(ModalScreen):
    BINDINGS = [("escape", "cancel", "Cancel")]

    def __init__(self, title: str, body: str, ok: str = "Delete") -> None:
        super().__init__()
        self.title_text, self.body, self.ok = title, body, ok

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Static(self.title_text, classes="dlg-title")
            yield Static(self.body, classes="dlg-note")
            with Horizontal(classes="dlg-buttons"):
                yield Button("Cancel", id="cancel")
                yield Button(self.ok, id="ok", variant="error")

    def on_button_pressed(self, ev: Button.Pressed) -> None:
        self.dismiss(ev.button.id == "ok")

    def action_cancel(self) -> None:
        self.dismiss(False)


class AdvancedDialog(ModalScreen):
    """Custom instructions (8,000 chars) + memory scope — mirrors the project 'Advanced settings'."""
    BINDINGS = [Binding("escape", "back", "Back", priority=True)]

    def __init__(self, instructions: str) -> None:
        super().__init__()
        self.initial = instructions

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Static("Advanced settings", classes="dlg-title")
            yield Static("CUSTOM INSTRUCTIONS", classes="dlg-label")
            yield TextArea(self.initial, id="instr", soft_wrap=True)
            yield Static("", id="count", classes="dlg-note")
            yield Static("MEMORY", classes="dlg-label")
            yield Static("Open — this project can access memories from outside chats, and vice versa.\n"
                         "Claude and Codex share the same memory.", classes="dlg-note")
            with Horizontal(classes="dlg-buttons"):
                yield Button("Back", id="back")

    def on_mount(self) -> None:
        self._count()
        self.query_one("#instr", TextArea).focus()

    def _count(self) -> None:
        n = len(self.query_one("#instr", TextArea).text)
        self.query_one("#count", Static).update(
            Text(f"{MAX_INSTRUCTIONS - n:,}/{MAX_INSTRUCTIONS:,} left",
                 style="#eb6f6f" if n > MAX_INSTRUCTIONS else "#6b6b6b"))

    def on_text_area_changed(self, ev: TextArea.Changed) -> None:
        self._count()

    def _done(self) -> None:
        self.dismiss(self.query_one("#instr", TextArea).text[:MAX_INSTRUCTIONS])

    def on_button_pressed(self, ev: Button.Pressed) -> None:
        self._done()

    def action_back(self) -> None:
        self._done()


class ProjectDialog(ModalScreen):
    """Create project / Project settings. Dismisses with {name, folders, instructions} or None."""
    BINDINGS = [("escape", "cancel", "Cancel")]

    def __init__(self, edit: bool = False, name: str = "", folders: Optional[list] = None,
                 instructions: str = "") -> None:
        super().__init__()
        self.edit = edit
        self.name0 = name
        self.folders: list[str] = list(folders or [])
        self.instructions = instructions

    def compose(self) -> ComposeResult:
        with Vertical(classes="dialog"):
            yield Static("Project settings" if self.edit else "Create project", classes="dlg-title")
            yield Static("PROJECT NAME", classes="dlg-label")
            yield Input(self.name0, placeholder="Project name", id="name", classes="dlg-input")
            yield Static("SOURCE FOLDERS" if not self.edit else "LOCAL FOLDERS", classes="dlg-label")
            yield Static("Folders apply to new local chats on this computer. Claude and Codex can read and edit "
                         "them; chats opened in this project start in the first folder.", classes="dlg-note")
            yield Vertical(id="folders")
            with Horizontal(classes="dlg-add"):
                yield FolderInput(placeholder="Add a folder — type a path, Tab completes, Enter adds",
                                  id="addfolder", classes="dlg-input")
                yield Button("Add", id="add")
            yield Static("", id="cands")
            yield Static("", id="err", classes="dlg-err")
            with Horizontal(classes="dlg-buttons"):
                if self.edit:
                    yield Button("Advanced", id="adv")
                    yield Button("Save", id="ok", variant="primary")
                else:
                    yield Button("Advanced", id="adv")
                    yield Button("Cancel", id="cancel")
                    yield Button("Create project", id="ok", variant="primary")

    async def on_mount(self) -> None:
        await self._rebuild()
        self.query_one("#name", Input).focus()

    async def _rebuild(self) -> None:
        box = self.query_one("#folders", Vertical)
        await box.remove_children()
        if not self.folders:
            await box.mount(Static("No folders yet — add one below", classes="dlg-empty"))
        for i, f in enumerate(self.folders):
            row = Horizontal(Static("▭ " + f.replace(str(Path.home()), "~"), classes="dlg-folder"),
                             Button("✕", id=f"rm{i}", classes="dlg-x"), classes="dlg-row")
            await box.mount(row)

    async def _add_folder(self) -> None:
        inp = self.query_one("#addfolder", Input)
        raw = inp.value.strip()
        if not raw:
            return
        p = expand(raw)
        if not p.is_dir():
            self.query_one("#err", Static).update(f"Not a folder: {p}")
            return
        rp = str(p.resolve())
        if rp not in self.folders:
            self.folders.append(rp)
        inp.value = ""
        self.query_one("#err", Static).update("")
        self.query_one("#cands", Static).update("")
        await self._rebuild()

    async def on_input_submitted(self, ev: Input.Submitted) -> None:
        if ev.input.id == "addfolder":
            await self._add_folder()
        else:
            self.query_one("#addfolder", Input).focus()

    async def on_button_pressed(self, ev: Button.Pressed) -> None:
        bid = ev.button.id or ""
        if bid == "add":
            await self._add_folder()
        elif bid.startswith("rm"):
            self.folders.pop(int(bid[2:]))
            await self._rebuild()
        elif bid == "adv":
            def got(text: Optional[str]) -> None:
                if text is not None:
                    self.instructions = text
            self.app.push_screen(AdvancedDialog(self.instructions), got)
        elif bid == "ok":
            await self._add_folder()  # pick up a path typed but not yet added
            name = self.query_one("#name", Input).value.strip()
            if not name:
                self.query_one("#err", Static).update("Give the project a name")
                return
            self.dismiss({"name": name, "folders": self.folders, "instructions": self.instructions})
        else:
            self.dismiss(None)

    def action_cancel(self) -> None:
        self.dismiss(None)


class ContextMenu(OptionList):
    """Floating right-click menu. Items: (label, action_id[, hint]) tuples; None = separator.

    Hover highlights, click or Enter picks, Esc / click-away closes. Picked actions go to
    AitermApp.menu_action(action, target, x, y).
    """

    def __init__(self, items: list, target, x: int, y: int, handler=None) -> None:
        self.handler = handler  # async/sync callable(action, target); default: AitermApp.menu_action
        rows = []
        self.w = max((len(i[0]) + (len(i[2]) + 3 if len(i) > 2 and i[2] else 0) for i in items if i), default=8) + 4
        for it in items:
            if it is None:
                rows.append(None)
                continue
            label, aid = it[0], it[1]
            hint = it[2] if len(it) > 2 else ""
            t = Text(" " + label)
            if hint:
                t.append(" " * max(2, self.w - len(label) - len(hint) - 3) + hint, style="#6b6b6b")
            rows.append(Option(t, id=aid))
        super().__init__(*rows, classes="ctxmenu")
        self.target, self.at = target, (x, y)
        self.n = len(items)

    def on_mount(self) -> None:
        sw, sh = self.app.size
        height = min(self.n + 2, max(5, sh - 2))
        x = max(0, min(self.at[0], sw - self.w - 3))
        y = max(0, min(self.at[1], sh - height))
        self.styles.width = self.w + 2
        self.styles.height = height
        self.styles.offset = (x, y)
        self.at = (x, y)
        self.focus()

    def on_option_list_option_selected(self, ev: OptionList.OptionSelected) -> None:
        ev.stop()
        action, target, (x, y) = ev.option_id, self.target, self.at
        self.remove()
        if self.handler:
            self.app.call_later(self.handler, action, target)
        else:
            self.app.call_later(self.app.menu_action, action, target, x, y)

    def on_blur(self, ev: events.Blur) -> None:
        self.remove()

    def on_key(self, ev: events.Key) -> None:
        if ev.key == "escape":
            ev.stop()
            self.remove()


class DragGhost(Static):
    """Small label that follows the mouse while dragging a sidebar item."""
