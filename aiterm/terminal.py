"""A real terminal inside a pane: a shell on a pseudo-terminal, drawn with pyte."""
from __future__ import annotations

import asyncio
import fcntl
import os
import pty
import re
import signal
import struct
import termios

import pyte
from rich.color import Color
from rich.segment import Segment
from rich.style import Style
from textual import events
from textual.strip import Strip
from textual.widget import Widget

_PRIVATE_CSI = re.compile(rb"\x1b\[[<>=][0-9;]*[a-zA-Z]")  # pyte would misread these as colours/underline
_ALT_SCREEN = re.compile(rb"\x1b\[\?(?:1049|1047|47)[hl]")

KEYS = {
    "enter": "\r", "tab": "\t", "shift+tab": "\x1b[Z", "backspace": "\x7f", "escape": "\x1b",
    "delete": "\x1b[3~", "insert": "\x1b[2~", "pageup": "\x1b[5~", "pagedown": "\x1b[6~",
    "up": "\x1b[A", "down": "\x1b[B", "right": "\x1b[C", "left": "\x1b[D", "home": "\x1b[H", "end": "\x1b[F",
    "ctrl+up": "\x1b[1;5A", "ctrl+down": "\x1b[1;5B", "ctrl+right": "\x1b[1;5C", "ctrl+left": "\x1b[1;5D",
    "alt+left": "\x1bb", "alt+right": "\x1bf", "alt+backspace": "\x1b\x7f",
    "ctrl+space": "\x00", "ctrl+at": "\x00", "ctrl+underscore": "\x1f", "ctrl+backslash": "\x1c",
    "f1": "\x1bOP", "f2": "\x1bOQ", "f3": "\x1bOR", "f4": "\x1bOS", "f5": "\x1b[15~", "f6": "\x1b[17~",
    "f7": "\x1b[18~", "f8": "\x1b[19~", "f9": "\x1b[20~", "f10": "\x1b[21~", "f11": "\x1b[23~", "f12": "\x1b[24~",
}
NAMED = {"black": "black", "red": "red", "green": "green", "brown": "yellow", "yellow": "yellow", "blue": "blue",
         "magenta": "magenta", "cyan": "cyan", "white": "white"}


def spawn(argv: list[str], cwd: str, env: dict, cols: int = 80, rows: int = 24) -> tuple[int, int]:
    """Start argv on a new pseudo-terminal. Returns (pid, master fd)."""
    pid, fd = pty.fork()
    if pid == 0:  # child: nothing but exec
        try:
            os.chdir(cwd)
        except OSError:
            pass
        try:
            os.execvpe(argv[0], argv, env)
        finally:
            os._exit(127)
    set_size(fd, cols, rows)
    return pid, fd


def set_size(fd: int, cols: int, rows: int) -> None:
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


def key_bytes(event: events.Key) -> str:
    k = event.key
    if k in KEYS:
        return KEYS[k]
    if k.startswith("ctrl+") and len(k) == 6 and k[5].isalpha():
        return chr(ord(k[5]) - 96)
    if k.startswith("alt+") and len(k) == 5:
        return "\x1b" + k[4]
    return event.character or ""


def _color(name: str, fallback: str = "default") -> Color:
    if name == "default":
        return Color.parse(fallback)
    bright = name.startswith("bright")
    base = name[6:] if bright else name
    if base in NAMED:
        return Color.parse(("bright_" if bright else "") + NAMED[base])
    try:
        return Color.parse("#" + name)
    except Exception:  # noqa: BLE001
        return Color.parse(fallback)


class TerminalPane(Widget, can_focus=True):
    """One shell. Keys go to it; the app's pane shortcuts are the only ones it doesn't receive."""

    def __init__(self, key: str, cwd: str, shell: str = "", **kw) -> None:
        super().__init__(id="v-" + key, classes="termpane", **kw)
        self.pane_key, self.cwd = key, cwd
        self.shell = shell or os.environ.get("SHELL", "/bin/zsh")
        self.pid = self.fd = 0
        self.screen_ = pyte.HistoryScreen(80, 24, history=2000, ratio=0.5)
        self.stream = pyte.ByteStream(self.screen_)
        self.dead = False
        self.border_title = "terminal"

    def on_mount(self) -> None:
        self.call_after_refresh(self.start)

    def start(self) -> None:
        cols, rows = max(20, self.content_size.width or 80), max(5, self.content_size.height or 24)
        self.screen_.reset()
        self.screen_.resize(rows, cols)
        env = dict(os.environ, TERM="xterm-256color", COLORTERM="truecolor", AITERM="1")
        self.pid, self.fd = spawn([self.shell, "-i", "-l"], self.cwd, env, cols, rows)
        os.set_blocking(self.fd, False)
        self.dead = False
        self.border_title = f"terminal — {self.cwd.replace(os.path.expanduser('~'), '~')}"
        asyncio.get_running_loop().add_reader(self.fd, self._read)

    def _read(self) -> None:
        try:
            data = os.read(self.fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            self.close_pty()
            self.dead = True
            self.border_title = "terminal — exited (enter restarts)"
            self.refresh()
            return
        while self.screen_.history.position < self.screen_.history.size:
            self.screen_.next_page()
        data = _ALT_SCREEN.sub(b"\x1b[2J\x1b[H", _PRIVATE_CSI.sub(b"", data))
        try:
            self.stream.feed(data)
        except Exception:  # noqa: BLE001 - a sequence pyte can't handle must not kill the app
            pass
        self.refresh()

    def close_pty(self) -> None:
        fd, pid, self.fd, self.pid = self.fd, self.pid, 0, 0
        if fd:
            try:
                asyncio.get_running_loop().remove_reader(fd)
            except RuntimeError:
                pass
            os.close(fd)
        if pid:
            try:
                os.kill(pid, signal.SIGHUP)
                if os.waitpid(pid, os.WNOHANG) == (0, 0):
                    asyncio.get_running_loop().run_in_executor(None, _reap, pid)
            except (OSError, RuntimeError):
                pass

    def on_unmount(self) -> None:
        self.close_pty()

    def write(self, text: str) -> None:
        if self.fd and text:
            try:
                os.write(self.fd, text.encode())
            except OSError:
                pass

    def on_resize(self, ev: events.Resize) -> None:
        cols, rows = max(20, self.content_size.width), max(5, self.content_size.height)
        self.screen_.resize(rows, cols)
        if self.fd:
            set_size(self.fd, cols, rows)
        self.refresh()

    def on_key(self, event: events.Key) -> None:
        event.stop()
        event.prevent_default()
        if self.dead:
            if event.key == "enter":
                self.start()
            return
        seq = key_bytes(event)
        if (1 << 5) in self.screen_.mode and event.key in ("up", "down", "left", "right"):  # application cursor keys
            seq = seq.replace("\x1b[", "\x1bO")
        self.write(seq)

    def on_paste(self, event: events.Paste) -> None:
        event.stop()
        text = event.text.replace("\r\n", "\r").replace("\n", "\r")
        if (2004 << 5) in self.screen_.mode:
            text = f"\x1b[200~{text}\x1b[201~"
        self.write(text)

    def on_mouse_scroll_up(self, event: events.MouseScrollUp) -> None:
        self.screen_.prev_page()
        self.refresh()

    def on_mouse_scroll_down(self, event: events.MouseScrollDown) -> None:
        self.screen_.next_page()
        self.refresh()

    def on_click(self) -> None:
        self.focus()

    def render_line(self, y: int) -> Strip:
        scr = self.screen_
        width = self.content_size.width
        base = self.rich_style
        if y >= scr.lines:
            return Strip.blank(width, base)
        line = scr.buffer[y]
        cur = scr.cursor
        show_cursor = self.has_focus and not cur.hidden and y == cur.y
        segs, run, style = [], "", None
        for x in range(min(scr.columns, width)):
            ch = line[x]
            fg = None if ch.fg == "default" else _color(ch.fg)
            bg = None if ch.bg == "default" else _color(ch.bg)
            st = base + Style(color=fg, bgcolor=bg, bold=ch.bold, italic=ch.italics, underline=ch.underscore,
                              reverse=ch.reverse ^ (show_cursor and x == cur.x))
            if st != style and run:
                segs.append(Segment(run, style))
                run = ""
            style = st
            run += ch.data
        if run:
            segs.append(Segment(run, style))
        return Strip(segs).adjust_cell_length(width, base)


def _reap(pid: int) -> None:
    import time
    for _ in range(20):
        if os.waitpid(pid, os.WNOHANG) != (0, 0):
            return
        time.sleep(0.1)
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
