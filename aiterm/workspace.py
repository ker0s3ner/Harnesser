"""Workspace tree: sections > subsections > projects > folders, with chats filed inside.

    Acme            (section)
      Web               (subsection)
        Website  ~/Dev/site   (project, optional directory)
          Bugs               (folder)

Nodes are addressed by slash paths: "Acme/Web/Website/Bugs". Each path segment
matches case-insensitively by exact name, then by unique prefix / substring.
Stored in ~/.config/aiterm/workspace.json.
"""
from __future__ import annotations

import json
import re
import time
import uuid
from pathlib import Path
from typing import Optional

KINDS = ("section", "sub", "project", "folder")
ALIASES = {"subsection": "sub", "subsec": "sub", "sec": "section", "proj": "project", "dir": "folder"}
# which parent kinds each kind may live under (None = top level)
PARENTS = {
    "section": {None},
    "sub": {"section", "sub"},
    "project": {None, "section", "sub"},
    "folder": {"project", "folder"},
}
PROJECT_ROOTS = ["Dev", "Developer", "Projects", "Code", "src"]
SKIP = {"node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build"}
AUTO_SECTION = "Dev"


def describe(path: Path) -> str:
    """One-line description from package.json / pyproject / README."""
    def clip(s: str) -> str:
        s = re.sub(r"[*_`]{1,3}", "", " ".join(s.split()))
        s = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", s)  # [text](url) -> text
        if len(s) < 12 or re.search(r"add your description|todo|lorem|description here", s, re.I):
            return ""
        return s if len(s) <= 110 else s[:109] + "…"
    try:
        pj = path / "package.json"
        if pj.exists():
            d = json.loads(pj.read_text()).get("description")
            if d and clip(d):
                return clip(d)
        pp = path / "pyproject.toml"
        if pp.exists():
            m = re.search(r'^description\s*=\s*"([^"]+)"', pp.read_text(), re.M)
            if m:
                return clip(m.group(1))
        for name in ("README.md", "README", "readme.md", "README.txt"):
            r = path / name
            if r.exists():
                for line in r.read_text(errors="replace").splitlines()[:40]:
                    line = line.strip()
                    if line and not line.startswith(("#", "!", "[", "<", "=", "-", "`", "|")) and clip(line):
                        return clip(line)
    except Exception:
        pass
    return ""


class Workspace:
    def __init__(self, file: Path):
        self.file = Path(file)
        self.nodes: dict[str, dict] = {}
        self.log: list[dict] = []        # every create / delete / edit / move, oldest first
        self.deleted: list[dict] = []    # restorable snapshots of deleted items (also block re-discovery)
        self.on_event = None             # optional callback(entry) — Memory mirrors it to a markdown file
        fresh = not self.file.exists()
        if not fresh:
            try:
                data = json.loads(self.file.read_text())
                self.nodes = data.get("nodes", {})
                self.log = data.get("log", [])
                self.deleted = data.get("deleted", [])
            except Exception:
                self.nodes = {}
        if fresh:
            self._seed()

    # -------------------------------------------------------------- storage --------
    def save(self) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps({"nodes": self.nodes, "log": self.log[-500:],
                                         "deleted": self.deleted[-50:]}, indent=1))

    # ---------------------------------------------------------------- history -------
    def _record(self, op: str, node: dict, where: Optional[str] = None, **extra) -> dict:
        """Append to the persistent history (caller saves)."""
        entry = {"t": time.strftime("%Y-%m-%d %H:%M"), "op": op, "kind": node["kind"], "name": node["name"],
                 "where": where if where is not None else (self.breadcrumb(node["parent"]) if node.get("parent") else ""),
                 "folders": self.folders_of(node)} | extra
        self.log.append(entry)
        if self.on_event:
            try:
                self.on_event(entry)
            except Exception:
                pass
        return entry

    @staticmethod
    def describe_event(e: dict) -> str:
        home = str(Path.home())
        kind = Workspace.LABEL.get(e["kind"], e["kind"])
        verb = {"create": "created", "delete": "deleted", "discover": "auto-added", "rename": "renamed",
                "edit": "edited", "move": "moved", "restore": "restored"}.get(e["op"], e["op"])
        s = f"{verb} {kind} “{e['name']}”"
        if e["op"] == "rename" and e.get("old"):
            s = f"renamed {kind} “{e['old']}” → “{e['name']}”"
        if e["op"] == "move" and e.get("to") is not None:
            s += f" → {e['to'] or 'top level'}"
        elif e.get("where"):
            s += f" ({'was in' if e['op'] == 'delete' else 'in'} {e['where']})"
        if e.get("count", 1) > 1:
            s += f" with {e['count'] - 1} item(s) inside"
        if e.get("folders"):
            s += "  [" + ", ".join(f.replace(home, "~") for f in e["folders"]) + "]"
        return s

    def tombstoned(self) -> set:
        """Folders of deleted projects: auto-discovery must not bring these back."""
        return {f for d in self.deleted for f in d.get("folders", [])}

    def _seed(self) -> None:
        gs = self._add("section", "Acme", None)
        self._add("sub", "Web", gs["id"])
        self._add("sub", "Acme", gs["id"])
        self.save()

    def _add(self, kind: str, name: str, parent: Optional[str], path: str = "", desc: str = "",
             folders: Optional[list] = None, instructions: str = "") -> dict:
        nid = "n" + uuid.uuid4().hex[:6]
        folders = list(folders if folders is not None else ([path] if path else []))
        self.nodes[nid] = {"id": nid, "kind": kind, "name": name, "parent": parent,
                           "path": folders[0] if folders else "", "folders": folders, "desc": desc,
                           "instructions": instructions, "created": time.strftime("%Y-%m-%d")}
        return self.nodes[nid]

    @staticmethod
    def folders_of(n: dict) -> list[str]:
        return n.get("folders") or ([n["path"]] if n.get("path") else [])

    # ---------------------------------------------------------------- queries ------
    def children(self, pid: Optional[str]) -> list[dict]:
        return [n for n in self.nodes.values() if n["parent"] == pid]

    def get(self, nid: str) -> Optional[dict]:
        return self.nodes.get(nid)

    def breadcrumb(self, nid: str, sep: str = " › ") -> str:
        parts, cur = [], self.nodes.get(nid)
        while cur:
            parts.append(cur["name"])
            cur = self.nodes.get(cur["parent"]) if cur["parent"] else None
        return sep.join(reversed(parts))

    def project_of(self, nid: str) -> Optional[dict]:
        cur = self.nodes.get(nid)
        while cur:
            if cur["kind"] == "project":
                return cur
            cur = self.nodes.get(cur["parent"]) if cur["parent"] else None
        return None

    def projects(self) -> list[dict]:
        return [n for n in self.nodes.values() if n["kind"] == "project"]

    def descendants(self, nid: str) -> list[str]:
        out = [nid]
        for c in self.children(nid):
            out += self.descendants(c["id"])
        return out

    # ----------------------------------------------------------------- resolve -----
    @staticmethod
    def _match(cands: list[dict], seg: str) -> Optional[dict]:
        seg = seg.strip().lower()
        for test in (lambda n: n["name"].lower() == seg,
                     lambda n: n["name"].lower().startswith(seg),
                     lambda n: seg in n["name"].lower()):
            hits = [n for n in cands if test(n)]
            if len(hits) == 1:
                return hits[0]
            if len(hits) > 1:
                raise ValueError(f"'{seg}' is ambiguous: " + ", ".join(h["name"] for h in hits))
        return None

    def resolve(self, path: str, kinds: Optional[tuple] = None) -> dict:
        segs = [s for s in re.split(r"\s*(?:/|›|>)\s*", path.strip()) if s]
        if not segs:
            raise ValueError("empty path")
        cur: Optional[str] = None
        for i, seg in enumerate(segs):
            hit = self._match(self.children(cur), seg)
            if hit is None and i == 0 and len(segs) == 1:  # lone name: search everywhere
                hit = self._match(list(self.nodes.values()), seg)
            if hit is None:
                raise ValueError(f"no such item: {seg}" + (f" (under {self.breadcrumb(cur)})" if cur else ""))
            cur = hit["id"]
        node = self.nodes[cur]
        if kinds and node["kind"] not in kinds:
            raise ValueError(f"'{node['name']}' is a {node['kind']}, expected {' or '.join(kinds)}")
        return node

    # ------------------------------------------------------------------ edit -------
    def create(self, kind: str, path: str, directory: str = "", desc: str = "",
               folders: Optional[list] = None, instructions: str = "") -> dict:
        """Create by slash path: 'Acme/Web/Website'. Last segment is the new name."""
        kind = ALIASES.get(kind, kind)
        segs = [s.strip() for s in re.split(r"\s*/\s*", path.strip()) if s.strip()]
        if not segs:
            raise ValueError("give a name or a path like 'Acme/Web'")
        parent = self.resolve("/".join(segs[:-1])) if len(segs) > 1 else None
        return self.create_in(kind, segs[-1], parent["id"] if parent else None,
                              ([directory] if directory else []) + list(folders or []), instructions, desc)

    def create_in(self, kind: str, name: str, parent_id: Optional[str], folders: Optional[list] = None,
                  instructions: str = "", desc: str = "") -> dict:
        kind = ALIASES.get(kind, kind)
        if kind not in KINDS:
            raise ValueError(f"kind must be one of: {', '.join(KINDS)}")
        name = name.strip()
        if not name:
            raise ValueError("name can't be empty")
        parent = self.nodes.get(parent_id) if parent_id else None
        parent_kind = parent["kind"] if parent else None
        if parent_kind not in PARENTS[kind]:
            want = " or ".join(str(k) for k in sorted(PARENTS[kind], key=str)).replace("None", "top level")
            raise ValueError(f"a {kind} goes under: {want}" + (f" (not under a {parent_kind})" if parent else ""))
        if any(c["name"].lower() == name.lower() for c in self.children(parent_id)):
            raise ValueError(f"'{name}' already exists there")
        fl = self.check_folders(list(folders or []))
        node = self._add(kind, name, parent_id, "", desc or (describe(Path(fl[0])) if fl else ""), fl,
                         instructions[:8000])
        for d in self.deleted:  # you asked for this folder explicitly -> no longer blocked
            d["folders"] = [f for f in d.get("folders", []) if f not in fl]
        self._record("create", node)
        self.save()
        return node

    @staticmethod
    def check_folders(paths: list) -> list[str]:
        out: list[str] = []
        for raw in paths:
            dp = Path(str(raw)).expanduser()
            if not dp.is_dir():
                raise ValueError(f"folder not found: {dp}")
            rp = str(dp.resolve())
            if rp not in out:
                out.append(rp)
        return out

    def update_project(self, nid: str, name: str, folders: list, instructions: str, desc: Optional[str] = None) -> None:
        n = self.nodes[nid]
        name = name.strip()
        if not name:
            raise ValueError("name can't be empty")
        sibs = self.children(n["parent"])
        if any(c["id"] != nid and c["name"].lower() == name.lower() for c in sibs):
            raise ValueError(f"'{name}' already exists there")
        fl = self.check_folders(folders)
        old_name, old_fl, old_ins = n["name"], self.folders_of(n), n.get("instructions", "")
        n.update(name=name, folders=fl, path=fl[0] if fl else "", instructions=instructions[:8000])
        if old_name != name:
            self._record("rename", n, old=old_name)
        if old_fl != fl or old_ins != n["instructions"]:
            self._record("edit", n, changed=[w for w, c in (("folders", old_fl != fl), ("instructions", old_ins != n["instructions"])) if c])
        if desc is not None:
            n["desc"] = desc
        elif not n.get("desc") and fl:
            n["desc"] = describe(Path(fl[0]))
        self.save()

    # ------------------------------------------------------------ move / order -----
    LABEL = {"section": "section", "sub": "subsection", "project": "project", "folder": "folder"}

    def walk(self) -> list[dict]:
        """All nodes in tree (outline) order."""
        out: list[dict] = []

        def rec(pid: Optional[str]) -> None:
            for n in self.children(pid):
                out.append(n)
                rec(n["id"])

        rec(None)
        return out

    def move(self, nid: str, parent_id: Optional[str], before_id: Optional[str] = None) -> None:
        """Re-parent a node (optionally placing it before a sibling). Validates kinds, cycles, names."""
        n = self.nodes[nid]
        if parent_id == nid or (parent_id and parent_id in self.descendants(nid)):
            raise ValueError("Can't move something into itself")
        parent = self.nodes.get(parent_id) if parent_id else None
        pk = parent["kind"] if parent else None
        if pk not in PARENTS[n["kind"]]:
            need = " or ".join(self.LABEL.get(k, "top level") if k else "top level"
                               for k in sorted(PARENTS[n["kind"]], key=str))
            raise ValueError(f"A {self.LABEL[n['kind']]} can only live in: {need}")
        if any(c["id"] != nid and c["name"].lower() == n["name"].lower() for c in self.children(parent_id)):
            raise ValueError(f"'{n['name']}' already exists there")
        n["parent"] = parent_id
        out: dict[str, dict] = {}
        placed = False
        for k, v in self.nodes.items():
            if k == nid:
                continue
            if before_id and k == before_id:
                out[nid] = n
                placed = True
            out[k] = v
        if not placed:
            out[nid] = n
        self.nodes = out
        self._record("move", n, to=self.breadcrumb(parent_id) if parent_id else "")
        self.save()

    def plan_drop(self, nid: str, target_id: Optional[str]) -> tuple[Optional[str], Optional[str]]:
        """Where does `nid` land when dropped on `target_id` (None = empty space)? -> (parent, before)."""
        n = self.nodes[nid]
        kind = n["kind"]
        if target_id is None:
            if None not in PARENTS[kind]:
                raise ValueError(f"A {self.LABEL[kind]} has to live inside a "
                                 + " or ".join(self.LABEL[k] for k in sorted(PARENTS[kind], key=str) if k))
            return None, None
        t = self.nodes[target_id]
        if target_id == nid or target_id in self.descendants(nid):
            raise ValueError("Can't drop something into itself")
        same = t["kind"] == kind and kind != "folder"
        if not same and t["kind"] in PARENTS[kind]:
            return target_id, None                      # drop ON a valid container -> goes inside
        parent = t["parent"]
        pk = self.nodes[parent]["kind"] if parent else None
        if pk in PARENTS[kind]:
            return parent, target_id                    # drop on a sibling -> placed before it
        raise ValueError(f"A {self.LABEL[kind]} can't go into a {self.LABEL[t['kind']]}")

    def move_targets(self, nid: str) -> list[tuple[str, Optional[str]]]:
        """Valid destinations for 'Move to…': [(label, parent_id|None)]."""
        n = self.nodes[nid]
        bad = set(self.descendants(nid))
        out: list[tuple[str, Optional[str]]] = []
        if None in PARENTS[n["kind"]] and n["parent"] is not None:
            out.append(("Top level", None))
        for c in self.walk():
            if c["id"] not in bad and c["kind"] in PARENTS[n["kind"]] and c["id"] != n["parent"]:
                out.append((self.breadcrumb(c["id"]), c["id"]))
        return out

    def shift(self, nid: str, delta: int) -> bool:
        """Move a node up/down among its siblings."""
        sibs = [c["id"] for c in self.children(self.nodes[nid]["parent"])]
        i = sibs.index(nid)
        j = i + delta
        if not 0 <= j < len(sibs):
            return False
        new_order = sibs[:]
        new_order[i], new_order[j] = new_order[j], new_order[i]
        keys = list(self.nodes)
        slots = [keys.index(k) for k in sibs]
        for slot, k in zip(slots, new_order):
            keys[slot] = k
        self.nodes = {k: self.nodes[k] for k in keys}
        self.save()
        return True

    def remove(self, nid: str) -> list[str]:
        """Delete a node and everything inside it. A snapshot is kept so it can be restored."""
        node = self.nodes[nid]
        ids = self.descendants(nid)
        folders = [f for i in ids if self.nodes[i]["kind"] == "project" for f in self.folders_of(self.nodes[i])]
        where = self.breadcrumb(node["parent"]) if node["parent"] else ""
        self.deleted.append({"t": time.strftime("%Y-%m-%d %H:%M"), "name": node["name"], "kind": node["kind"],
                             "parent": node["parent"], "where": where, "folders": folders,
                             "nodes": [dict(self.nodes[i]) for i in ids]})
        self._record("delete", node, where=where, count=len(ids))
        for i in ids:
            self.nodes.pop(i, None)
        self.save()
        return ids

    def restore(self, ref: str) -> dict:
        """Bring back a deleted item: ref = 1-based index (1 = newest) or a name."""
        if not self.deleted:
            raise ValueError("Nothing has been deleted")
        ref = str(ref).strip()
        if ref.isdigit():
            i = len(self.deleted) - int(ref)
            if not 0 <= i < len(self.deleted):
                raise ValueError("No such entry — see /restore for the list")
        else:
            hits = [k for k in range(len(self.deleted) - 1, -1, -1) if self.deleted[k]["name"].lower() == ref.lower()]
            hits = hits or [k for k in range(len(self.deleted) - 1, -1, -1) if ref.lower() in self.deleted[k]["name"].lower()]
            if not hits:
                raise ValueError(f"Nothing deleted matches '{ref}'")
            i = hits[0]
        d = self.deleted[i]
        root = d["nodes"][0]
        parent = d["parent"] if d["parent"] in self.nodes else None
        if parent is None and None not in PARENTS[root["kind"]]:
            raise ValueError(f"Its {self.LABEL.get(self.nodes.get(d['parent'], {}).get('kind', 'section'), 'parent')} "
                             "was deleted too — restore that first")
        if any(n["id"] in self.nodes for n in d["nodes"]):
            raise ValueError("Already restored")
        if any(c["name"].lower() == root["name"].lower() for c in self.children(parent)):
            raise ValueError(f"'{root['name']}' already exists there")
        for n in d["nodes"]:
            self.nodes[n["id"]] = dict(n)
        self.nodes[root["id"]]["parent"] = parent
        self.deleted.pop(i)
        self._record("restore", self.nodes[root["id"]])
        self.save()
        return self.nodes[root["id"]]

    def rename(self, nid: str, name: str) -> None:
        old = self.nodes[nid]["name"]
        self.nodes[nid]["name"] = name
        self._record("rename", self.nodes[nid], old=old)
        self.save()

    def set_status(self, nid: str, status: str) -> None:
        n = self.nodes[nid]
        if n.get("status", "active") != status:
            n["status"] = status
            self._record("edit", n, changed=[f"status → {status}"])
            self.save()

    def set_desc(self, nid: str, desc: str) -> None:
        self.nodes[nid]["desc"] = desc
        self.save()

    # ----------------------------------------------------------- directories -------
    def project_for_cwd(self, cwd: str, create: bool = False) -> Optional[dict]:
        try:
            p = Path(cwd).expanduser().resolve()
        except OSError:
            return None
        best, best_len = None, -1
        for n in self.projects():
            for f in self.folders_of(n):
                if p == Path(f) or Path(f) in p.parents:
                    if len(f) > best_len:
                        best, best_len = n, len(f)
        if best or not create:
            return best
        for anc in [p, *p.parents]:
            if (anc / ".git").exists() and anc != Path.home():
                return self._auto_project(anc)
        return None

    def _auto_section(self) -> dict:
        for n in self.children(None):
            if n["kind"] == "section" and n["name"].lower() == AUTO_SECTION.lower():
                return n
        return self._add("section", AUTO_SECTION, None)

    def _auto_project(self, path: Path) -> Optional[dict]:
        if str(path) in self.tombstoned():
            return None  # you deleted this project; don't resurrect it
        sec = self._auto_section()
        n = self._add("project", path.name, sec["id"], str(path), describe(path))
        self._record("discover", n)
        self.save()
        return n

    def scan(self, home: Optional[Path] = None) -> int:
        """Register every directory directly under ~/Dev (and friends) as a project in 'Dev'."""
        home = home or Path.home()
        known = {f for n in self.projects() for f in self.folders_of(n)} | self.tombstoned()
        added = 0
        for rootname in PROJECT_ROOTS:
            base = home / rootname
            if not base.is_dir():
                continue
            try:
                kids = sorted(base.iterdir())
            except OSError:
                continue
            for p in kids[:80]:
                if p.is_dir() and not p.name.startswith(".") and p.name not in SKIP:
                    rp = str(p.resolve())
                    if rp not in known:
                        sec = self._auto_section()
                        n = self._add("project", p.name, sec["id"], rp, describe(p))
                        self._record("discover", n)
                        known.add(rp)
                        added += 1
        if added:
            self.save()
        return added

    # --------------------------------------------------------------- outline -------
    def outline(self, mark: str = "", with_paths: bool = True, indent: str = "  ") -> list[str]:
        home = str(Path.home())
        lines: list[str] = []

        def walk(pid: Optional[str], depth: int) -> None:
            for n in self.children(pid):
                tag = {"section": "§", "sub": "·", "project": "◆", "folder": "▪"}[n["kind"]]
                extra = ""
                if n["kind"] == "project" and self.folders_of(n):
                    extra += ("  (" + ", ".join(f.replace(home, "~") for f in self.folders_of(n)) + ")") if with_paths else ""
                if n["desc"]:
                    extra += f" — {n['desc']}"
                here = "   ← current" if mark and n["id"] == mark else ""
                lines.append(f"{indent * depth}{tag} {n['name']}{extra}{here}")
                walk(n["id"], depth + 1)

        walk(None, 0)
        return lines
