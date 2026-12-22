"""Shared memory for Claude and Codex.

Layout (under ~/.config/aiterm/memory/):
    facts.md              durable facts about the user / preferences (agents may append)
    projects/<slug>.md    per-project notes (agents may append)
    chats/<id>.md         full transcript of every chat, kept after the tab is closed
    chats/<id>.json       small metadata record used to build the index
The section/project tree itself lives in ../workspace.json (see workspace.py).

Every turn, `Memory.briefing()` builds a compact briefing (facts, workspace outline with the
current location marked, current project notes, recent chats) that is injected into the
provider's system-level instructions. It also tells the agent where the full files live so it
can grep older transcripts itself, and how to save new things.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Optional

from .tracker import Tracker
from .workspace import Workspace


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "project"


def _clip(s: str, n: int) -> str:
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1] + "…"


def _tail(s: str, n: int) -> str:
    return s if len(s) <= n else "…" + s[-n:]


class Memory:
    def __init__(self, root: Path, ws: Workspace):
        self.root = Path(root)
        self.ws = ws
        self.facts = self.root / "facts.md"
        self.proj_dir = self.root / "projects"
        self.chat_dir = self.root / "chats"
        for d in (self.root, self.proj_dir, self.chat_dir):
            d.mkdir(parents=True, exist_ok=True)
        if not self.facts.exists():
            self.facts.write_text("# Facts about the user\n\n")
        self.history = self.root / "project-history.md"
        if not self.history.exists():
            self.history.write_text("# Project history\n\nEvery section / project / folder the user created, "
                                    "renamed, edited, moved or deleted (newest last).\n\n")
        ws.on_event = self._mirror_event
        self.tracker = Tracker(self.root)

    def _mirror_event(self, e: dict) -> None:
        with self.history.open("a") as fh:
            fh.write(f"- {e['t']} · {Workspace.describe_event(e)}\n")

    # ------------------------------------------------------------- location -------
    def project_of(self, session) -> Optional[dict]:
        """The session's project: its filed node first, then the directory it is working in."""
        node = getattr(session, "node", "")
        if node:
            p = self.ws.project_of(node)
            if p:
                return p
        return self.ws.project_for_cwd(session.cwd, create=False)

    def notes_path(self, project: dict) -> Path:
        return self.proj_dir / f"{_slug(project['name'])}-{project['id']}.md"

    # ------------------------------------------------------------- remember -------
    def remember(self, text: str, project: Optional[dict] = None) -> Path:
        stamp = time.strftime("%Y-%m-%d")
        if project:
            f = self.notes_path(project)
            if not f.exists():
                f.write_text(f"# {project['name']} — notes\n\n- location: {self.ws.breadcrumb(project['id'])}\n"
                             + (f"- path: {project['path']}\n" if project["path"] else "") + "\n")
        else:
            f = self.facts
        with f.open("a") as fh:
            fh.write(f"- {text.strip()}  _({stamp})_\n")
        return f

    # ---------------------------------------------------------------- chats -------
    def _meta_path(self, sid: str) -> Path:
        return self.chat_dir / f"{sid}.json"

    def chat_path(self, sid: str) -> Path:
        return self.chat_dir / f"{sid}.md"

    def _where(self, session) -> str:
        node = getattr(session, "node", "")
        if node and self.ws.get(node):
            return self.ws.breadcrumb(node)
        proj = self.ws.project_for_cwd(session.cwd, create=True)
        return self.ws.breadcrumb(proj["id"]) if proj else ""

    def record_turn(self, session, user: str, assistant: str, provider: str) -> None:
        """Append one exchange to the chat's transcript and refresh its metadata."""
        now = time.strftime("%Y-%m-%d %H:%M")
        where = self._where(session)
        md, meta_p = self.chat_path(session.id), self._meta_path(session.id)
        try:
            meta = json.loads(meta_p.read_text())
        except Exception:
            meta = {"created": now}
        meta.update(title=session.title, cwd=session.cwd, where=where, updated=now,
                    last_user=_clip(user, 140), turns=meta.get("turns", 0) + 1)
        meta_p.write_text(json.dumps(meta))
        header = ""
        if not md.exists():
            header = (f"# {session.title}\n\n- chat: {session.id}\n- filed under: {where or '—'}\n"
                      f"- cwd: {session.cwd}\n- started: {meta['created']}\n\n")
        with md.open("a") as fh:
            fh.write(f"{header}## {now} · user\n{user.strip()}\n\n"
                     f"## {now} · assistant ({provider})\n{assistant.strip()}\n\n")

    def import_history(self, session) -> None:
        """Back-fill a transcript for chats that predate the memory feature."""
        if self.chat_path(session.id).exists() or not session.history:
            return
        now, where = time.strftime("%Y-%m-%d %H:%M"), self._where(session)
        out = [f"# {session.title}\n\n- chat: {session.id}\n- filed under: {where or '—'}\n"
               f"- cwd: {session.cwd}\n- imported: {now}\n\n"]
        last_user = ""
        for role, text, *rest in session.history:
            who = "user" if role == "user" else f"assistant ({rest[0] if rest else '?'})"
            out.append(f"## {who}\n{str(text).strip()}\n\n")
            if role == "user":
                last_user = text
        self.chat_path(session.id).write_text("".join(out))
        self._meta_path(session.id).write_text(json.dumps({
            "title": session.title, "cwd": session.cwd, "where": where, "created": now, "updated": now,
            "last_user": _clip(last_user, 140), "turns": len(session.history) // 2}))

    def recent_chats(self, exclude: str = "", limit: int = 12) -> list[dict]:
        out = []
        for p in self.chat_dir.glob("*.json"):
            try:
                m = json.loads(p.read_text())
            except Exception:
                continue
            if p.stem != exclude:
                m["id"] = p.stem
                out.append(m)
        out.sort(key=lambda m: m.get("updated", ""), reverse=True)
        return out[:limit]

    def stats(self) -> dict:
        facts = [l for l in self.facts.read_text().splitlines() if l.startswith("- ")]
        return {"facts": len(facts), "projects": len(self.ws.projects()),
                "chats": len(list(self.chat_dir.glob("*.json"))), "deleted": len(self.ws.deleted)}

    # ------------------------------------------------------------- briefing -------
    def briefing(self, session) -> str:
        proj = self.project_of(session)
        node = self.ws.get(getattr(session, "node", "") or "")
        parts = [
            "# Shared memory (aiterm)\n"
            "You are being used through the user's own terminal workspace, which shares one memory between "
            "Claude and Codex. Use what follows as background; don't recite it unless it is relevant.\n"
            f"- Memory directory: {self.root}\n"
            f"- To remember something durable about the user, append a bullet to {self.facts}\n"
            + (f"- To remember something about the current project ({proj['name']}), append a bullet to "
               f"{self.notes_path(proj)}\n" if proj else "")
            + f"- Full transcripts of every earlier chat are in {self.chat_dir}/<id>.md — grep them when the "
              "user refers to something discussed before.\n"
              "- Only save things the user would want remembered next week; keep each bullet one line."
        ]
        if node:
            parts.append(f"## This chat is filed under\n{self.ws.breadcrumb(node['id'])}")
        if proj and proj.get("instructions"):
            parts.append(f"## Project instructions ({proj['name']}) — follow these\n{proj['instructions'][:8000]}")

        facts = [l for l in self.facts.read_text().splitlines() if l.startswith("- ")]
        if facts:
            parts.append("## Facts\n" + _tail("\n".join(facts), 3000))

        outline = self.ws.outline(mark=(node or proj or {}).get("id", ""))
        if outline:
            parts.append("## Workspace (sections › subsections › projects › folders)\n"
                         + _tail("\n".join(outline[:70]), 4500))

        if proj:
            np = self.notes_path(proj)
            if np.exists():
                parts.append(f"## Notes for {proj['name']}\n" + _tail(np.read_text(), 2500))

        tp = self.tracker.path(proj)
        open_t = self.tracker.open_summary(proj)
        if proj or open_t:
            block = [f"## Tickets for {self.tracker.title(proj)}"] + (open_t or ["(none open)"]) + [
                f"- Edit {tp} to change them: `[ ]` todo, `[~]` in progress, `[x]` done; add `- [ ] Title (high)` "
                "for a new ticket. Update tickets when you finish related work."]
            parts.append("\n".join(block))

        recent = [Workspace.describe_event(e) for e in self.ws.log if e["op"] != "discover"][-8:]
        gone = [f"{d['name']} ({d['t'][:10]})" for d in self.ws.deleted[-8:]]
        if recent or gone:
            block = ["## Project history (most recent last)"] + [f"- {r}" for r in recent]
            if gone:
                block.append("- Deleted and not restored — don't assume these exist: " + ", ".join(gone))
            block.append(f"- Full log: {self.history}")
            parts.append("\n".join(block))

        chats = self.recent_chats(exclude=session.id)
        if chats:
            lines = []
            for c in chats:
                where = f" [{c['where']}]" if c.get("where") else ""
                lines.append(f"- {c.get('updated', '')[:10]} · {_clip(c.get('title', ''), 40)}{where} · "
                             f"last ask: “{c.get('last_user', '')}” · {c['id']}.md")
            parts.append("## Recent chats (newest first)\n" + "\n".join(lines))
        return "\n\n".join(parts)
