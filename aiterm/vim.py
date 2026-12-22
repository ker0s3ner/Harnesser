"""Vim editing for the prompt box, plus custom mappings from ~/.config/aiterm/init.lua."""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

TEMPLATE = """-- aiterm config. Reload with /vim reload
-- The standard vim keys work already; add your own here.
vim.g.mapleader = " "

vim.keymap.set("i", "jk", "<Esc>")          -- leave insert mode
vim.keymap.set("n", "<leader>v", ":vsplit") -- chat beside chat
vim.keymap.set("n", "<leader>t", ":term")   -- terminal pane
vim.keymap.set("n", "<leader>m", ":model")
vim.keymap.set("n", "H", "^")
vim.keymap.set("n", "L", "$")
"""

# Runs under the system `lua`: collects mappings and prints them as \\x1f-separated records.
_BOOT = r'''
local function out(...) io.write(table.concat({...}, "\31"), "\30") end
local function map(mode, lhs, rhs)
  if type(mode) == "table" then for _, m in ipairs(mode) do map(m, lhs, rhs) end return end
  if type(rhs) ~= "string" then out("warn", "mapping " .. tostring(lhs) .. ": only string targets work") return end
  out("map", mode == "" and "n" or mode, lhs, rhs)
end
local g = setmetatable({}, { __newindex = function(_, k, v) if k == "mapleader" then out("leader", tostring(v)) end end })
vim = { g = g, keymap = { set = map }, api = { nvim_set_keymap = map }, o = {}, opt = {} }
aiterm = { g = g, keymap = vim.keymap, map = map,
           set = function(k, v) out("set", tostring(k), tostring(v)) end }
dofile(arg[1])
'''


def load_lua(path: Path) -> tuple[dict, str, dict, list[str]]:
    """-> (maps{mode:{lhs:rhs}}, leader, settings, warnings)"""
    maps: dict = {"n": {}, "i": {}, "v": {}}
    leader, settings, warns = " ", {}, []
    if not path.is_file():
        return maps, leader, settings, warns
    if not shutil.which("lua"):
        return maps, leader, settings, ["init.lua needs `lua` on PATH (brew install lua)"]
    try:
        p = subprocess.run(["lua", "-", str(path)], input=_BOOT, capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.TimeoutExpired) as e:
        return maps, leader, settings, [f"init.lua: {e}"]
    if p.returncode:
        warns.append("init.lua: " + p.stderr.strip()[-300:])
    raw = []
    for rec in p.stdout.split("\x1e"):
        f = rec.split("\x1f")
        if f[0] == "leader" and len(f) == 2:
            leader = f[1]
        elif f[0] == "set" and len(f) == 3:
            settings[f[1]] = f[2]
        elif f[0] == "map" and len(f) == 4:
            raw.append(f[1:])
        elif f[0] == "warn":
            warns.append(f[1])
    for mode, lhs, rhs in raw:
        lhs = re.sub(r"(?i)<leader>", lambda _: leader, lhs)
        maps.setdefault(mode, {})[tuple(tokens(lhs))] = rhs
    return maps, leader, settings, warns


def tokens(s: str) -> list[str]:
    """'a<Esc><C-w>' -> ['a', '<esc>', '<c-w>']"""
    return [t.lower() if t.startswith("<") and len(t) > 1 else t for t in re.findall(r"<[^<>\s]+>|.", s, re.S)]


def token_of(key: str, char: str | None) -> str:
    named = {"escape": "<esc>", "enter": "<cr>", "backspace": "<bs>", "tab": "<tab>"}
    if key in named:
        return named[key]
    if key.startswith("ctrl+"):
        return f"<c-{key[5:]}>"
    if key == "space":
        return " "
    return char if char and char.isprintable() else f"<{key}>"


class Vim:
    """State machine over a TextArea. `run_command(text)` executes ':' / '/' mapping targets."""

    def __init__(self, area, maps: dict, run_command, pane_command, submit, history) -> None:
        self.a, self.maps = area, maps
        self.run_command, self.pane_command, self.submit, self.history = run_command, pane_command, submit, history
        self.mode = "insert"
        self.pending = ""          # operator / prefix: d c y g <c-w>
        self.count = ""
        self.seq: tuple = ()       # partial custom mapping
        self.register = ""
        self.linewise = False
        self.anchor = (0, 0)

    # -- positions ----------------------------------------------------------------
    @property
    def text(self) -> str:
        return self.a.text

    def _off(self, loc=None) -> int:
        r, c = loc or self.a.cursor_location
        lines = self.text.split("\n")
        return sum(len(x) + 1 for x in lines[:r]) + c

    def _loc(self, off: int):
        off = max(0, min(len(self.text), off))
        before = self.text[:off]
        return before.count("\n"), len(before) - (before.rfind("\n") + 1)

    def _go(self, off: int) -> None:
        self.a.move_cursor(self._loc(off))

    def _line(self) -> tuple[int, int]:
        o = self._off()
        start = self.text.rfind("\n", 0, o) + 1
        end = self.text.find("\n", o)
        return start, len(self.text) if end < 0 else end

    def _word(self, kind: str, o: int) -> int:
        t = self.text
        cls = lambda ch: 0 if ch.isspace() else 1 if ch.isalnum() or ch == "_" else 2
        if kind == "w":
            if o < len(t):
                k = cls(t[o])
                while o < len(t) and k and cls(t[o]) == k:
                    o += 1
            while o < len(t) and t[o].isspace():
                o += 1
        elif kind == "e":
            o += 1
            while o < len(t) and t[o].isspace():
                o += 1
            while o + 1 < len(t) and cls(t[o + 1]) == cls(t[o]):
                o += 1
        else:  # b
            o -= 1
            while o > 0 and t[o].isspace():
                o -= 1
            while o > 0 and cls(t[o - 1]) == cls(t[o]):
                o -= 1
        return max(0, o)

    def _motion(self, k: str, n: int):
        """Target offset for a motion key, or None."""
        o = self._off()
        start, end = self._line()
        r, c = self.a.cursor_location
        if k == "h":
            return max(start, o - n)
        if k == "l":
            return min(end, o + n)
        if k in ("w", "e", "b"):
            for _ in range(n):
                o = self._word(k, o)
            return o
        if k == "0":
            return start
        if k == "^":
            return start + len(self.text[start:end]) - len(self.text[start:end].lstrip())
        if k == "$":
            return end
        if k == "G":
            return len(self.text)
        if k in ("j", "k"):
            rows = self.text.split("\n")
            nr = max(0, min(len(rows) - 1, r + (n if k == "j" else -n)))
            return self._off((nr, min(c, len(rows[nr]))))
        return None

    # -- editing ------------------------------------------------------------------
    def _cut(self, a: int, b: int, keep: bool = True, linewise: bool = False) -> None:
        a, b = sorted((a, b))
        if keep:
            self.register, self.linewise = self.text[a:b], linewise
        self.a.delete(self._loc(a), self._loc(b))
        self._go(a)

    def set_mode(self, mode: str) -> None:
        if mode == "normal" and self.mode == "insert":
            r, c = self.a.cursor_location
            if c:
                self.a.move_cursor((r, c - 1))
        if mode != "visual":
            self.a.move_cursor(self.a.cursor_location)  # drop the selection
        self.mode, self.pending, self.count = mode, "", ""

    # -- entry point --------------------------------------------------------------
    def handle(self, key: str, char: str | None) -> bool:
        tok = token_of(key, char)
        table = self.maps.get(self.mode[0], {})
        seq = self.seq + (tok,)
        hit = table.get(seq)
        if self.mode == "insert":
            # typed characters appear at once; a completed mapping removes them again
            if hit is not None:
                for _ in range(len(self.seq)):
                    self.a.action_delete_left()
                self.seq = ()
                self.feed(hit)
                return True
            if any(k[: len(seq)] == seq for k in table):
                self.seq = seq
            else:
                self.seq = (tok,) if any(k[:1] == (tok,) for k in table) else ()
            if tok == "<esc>":
                self.set_mode("normal")
                return True
            return False
        if hit is not None:
            self.seq = ()
            self.feed(hit)
            return True
        if not self.pending and any(k[: len(seq)] == seq for k in table):
            self.seq = seq
            return True
        self.seq = ()
        return self.normal(tok)

    def feed(self, rhs: str) -> None:
        if rhs.startswith((":", "/")):
            self.run_command(re.sub(r"(?i)<cr>$", "", rhs)[1:])
            return
        for t in tokens(rhs):
            if self.mode == "insert":
                if t == "<esc>":
                    self.set_mode("normal")
                elif t == "<cr>":
                    self.submit()
                elif t == "<bs>":
                    self.a.action_delete_left()
                else:
                    self.a.insert(" " if t == "<space>" else t)
            else:
                self.normal(" " if t == "<space>" else t)

    def normal(self, k: str) -> bool:
        visual = self.mode == "visual"
        if k == "<cr>":
            self.set_mode("insert")
            self.submit()
            return True
        if k == "<esc>":
            busy = visual or self.pending or self.count
            self.set_mode("normal")
            return bool(busy)
        if len(k) == 1 and k.isdigit() and (self.count or k != "0"):
            self.count += k
            return True
        n = int(self.count or 1)
        op = self.pending
        if op == "<c-w>":
            self.pending = ""
            self.pane_command(k)
            return True
        if op == "g":
            self.pending = ""
            if k == "g":
                self._go(0)
            return True
        if op in ("d", "c", "y"):
            self.pending, self.count = "", ""
            if k == op:  # dd cc yy
                a, b = self._line()
                self.register, self.linewise = self.text[a:b], True
                if op == "d":
                    self._cut(a - 1 if b == len(self.text) and a else a, min(len(self.text), b + 1), keep=False)
                elif op == "c":
                    self._cut(a, b, keep=False)
                    self.mode = "insert"
                return True
            to = self._motion("e" if op == "c" and k == "w" else k, n)
            if to is None:
                return True
            o = self._off()
            if k == "e" or (op == "c" and k == "w"):
                to += 1
            if op == "y":
                a, b = sorted((o, to))
                self.register, self.linewise = self.text[a:b], False
            else:
                self._cut(o, to)
                if op == "c":
                    self.mode = "insert"
            return True
        self.count = ""
        if visual and k in ("d", "x", "y", "c"):
            a, b = sorted((self._off(self.anchor), self._off()))
            b += 1
            self.a.move_cursor(self._loc(a))
            if k == "y":
                self.register, self.linewise = self.text[a:b], False
            else:
                self._cut(a, b)
            self.mode = "insert" if k == "c" else "normal"
            return True
        start, end = self._line()
        o = self._off()
        if k in ("j", "k") and "\n" not in self.text and not visual:
            self.history(1 if k == "j" else -1)
            return True
        target = self._motion(k, n)
        if target is not None:
            if visual:
                self.a.move_cursor(self._loc(target), select=True)
            else:
                self._go(target)
        elif k in ("i", "a", "I", "A"):
            self.mode = "insert"
            self._go({"i": o, "a": min(end, o + 1), "I": start, "A": end}[k])
        elif k in ("o", "O"):
            self.mode = "insert"
            self._go(end if k == "o" else start)
            self.a.insert("\n")
            if k == "O":
                self._go(start)
        elif k == "x":
            self._cut(o, min(end, o + n))
        elif k in ("D", "C"):
            self._cut(o, end)
            if k == "C":
                self.mode = "insert"
        elif k == "p" or k == "P":
            if self.register:
                if self.linewise:
                    self._go(end if k == "p" else start)
                    self.a.insert("\n" + self.register if k == "p" else self.register + "\n")
                else:
                    self._go(min(end, o + 1) if k == "p" else o)
                    self.a.insert(self.register)
        elif k == "u":
            self.a.undo()
        elif k == "<c-r>":
            self.a.redo()
        elif k == "v":
            if visual:
                self.set_mode("normal")
            else:
                self.mode, self.anchor = "visual", self.a.cursor_location
        elif k in ("d", "c", "y", "g", "<c-w>"):
            self.pending = k
        elif k == ":" and not self.text:
            self.mode = "insert"
            self.a.insert("/")
        elif len(k) > 1:
            return False  # ctrl+… and friends keep their usual meaning
        return True
