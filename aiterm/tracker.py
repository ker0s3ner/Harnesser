"""Ticket tracker: one markdown checklist per project under memory/tickets/.

    # Tickets — Website

    - [ ] T-1 Fix nav bug  (high)
    - [~] T-2 Write the pricing copy
    - [x] T-3 Set up CI  (low)

`[ ]` todo · `[~]` in progress · `[x]` done · optional `(high|med|low)`. Claude and Codex can edit the file
directly (a line without a `T-n` id gets one the next time it is read).
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

STATUS_CHAR = {"todo": " ", "doing": "~", "done": "x"}
CHAR_STATUS = {" ": "todo", "~": "doing", "x": "done", "X": "done"}
ORDER = ["todo", "doing", "done"]
PRIOS = ["high", "med", "low"]
LINE = re.compile(r"^- \[([ ~xX])\]\s*(?:T-(\d+)\s+)?(.*?)(?:\s+\((high|med|low)\))?\s*$")
PROJECT_STATUSES = ["active", "paused", "done", "idea"]


@dataclass
class Ticket:
    id: int
    title: str
    status: str = "todo"
    prio: str = "med"
    note: str = ""

    @property
    def key(self) -> str:
        return f"T-{self.id}"


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "project"


class Tracker:
    GENERAL = "general"

    def __init__(self, root: Path):
        self.dir = Path(root) / "tickets"
        self.dir.mkdir(parents=True, exist_ok=True)

    # ----------------------------------------------------------------- files ------
    def path(self, project: Optional[dict]) -> Path:
        name = self.GENERAL if not project else f"{_slug(project['name'])}-{project['id']}"
        return self.dir / f"{name}.md"

    def title(self, project: Optional[dict]) -> str:
        return "General" if not project else project["name"]

    def load(self, project: Optional[dict]) -> list[Ticket]:
        p = self.path(project)
        if not p.exists():
            return []
        out: list[Ticket] = []
        last: Optional[Ticket] = None
        fixed = False
        for line in p.read_text().splitlines():
            m = LINE.match(line.rstrip())
            if m:
                tid = int(m.group(2)) if m.group(2) else 0
                last = Ticket(tid, m.group(3).strip(), CHAR_STATUS[m.group(1)], m.group(4) or "med")
                fixed = fixed or not tid
                out.append(last)
            elif last is not None and line.startswith("  ") and line.strip():
                last.note += (("\n" if last.note else "") + line.strip())
        used = {t.id for t in out if t.id}
        nxt = max(used, default=0) + 1
        for t in out:
            if not t.id:
                t.id = nxt
                nxt += 1
        if fixed:
            self.save(project, out)
        return out

    def save(self, project: Optional[dict], tickets: list[Ticket]) -> None:
        lines = [f"# Tickets — {self.title(project)}", ""]
        for t in tickets:
            prio = "" if t.prio == "med" else f"  ({t.prio})"
            lines.append(f"- [{STATUS_CHAR[t.status]}] T-{t.id} {t.title}{prio}")
            for n in t.note.splitlines():
                lines.append("  " + n)
        self.path(project).write_text("\n".join(lines) + "\n")

    # ------------------------------------------------------------------ edits -----
    def add(self, project: Optional[dict], title: str, prio: str = "med") -> Ticket:
        title = title.strip()
        if not title:
            raise ValueError("A ticket needs a title")
        ts = self.load(project)
        t = Ticket(max((x.id for x in ts), default=0) + 1, title, "todo", prio if prio in PRIOS else "med")
        ts.append(t)
        self.save(project, ts)
        return t

    def update(self, project: Optional[dict], tid: int, **kw) -> Optional[Ticket]:
        ts = self.load(project)
        for t in ts:
            if t.id == tid:
                for k, v in kw.items():
                    setattr(t, k, v)
                self.save(project, ts)
                return t
        return None

    def delete(self, project: Optional[dict], tid: int) -> None:
        self.save(project, [t for t in self.load(project) if t.id != tid])

    def shift(self, project: Optional[dict], tid: int, delta: int) -> Optional[Ticket]:
        ts = self.load(project)
        for t in ts:
            if t.id == tid:
                t.status = ORDER[max(0, min(len(ORDER) - 1, ORDER.index(t.status) + delta))]
                self.save(project, ts)
                return t
        return None

    def counts(self, project: Optional[dict]) -> tuple[int, int, int]:
        """(todo, doing, done)"""
        ts = self.load(project) if self.path(project).exists() else []
        return (sum(t.status == "todo" for t in ts), sum(t.status == "doing" for t in ts),
                sum(t.status == "done" for t in ts))

    def open_summary(self, project: Optional[dict], limit: int = 12) -> list[str]:
        return [f"{t.key} [{'~' if t.status == 'doing' else ' '}] {t.title}" + ("" if t.prio == "med" else f" ({t.prio})")
                for t in self.load(project) if t.status != "done"][:limit]


def bar(frac: float, width: int = 20) -> str:
    n = int(round(max(0.0, min(1.0, frac)) * width))
    return "█" * n + "░" * (width - n)
