"""What a turn changed on disk, in a git repository: the working tree before against after."""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def _git(cwd: str, *args: str, env=None) -> str:
    # a repository's own config must not be able to run programs just because we looked at it
    return subprocess.run(["git", "-C", cwd, "-c", "core.fsmonitor=false", *args], capture_output=True, text=True,
                          timeout=10, env=env, check=True).stdout.strip()


def snapshot(cwd: str) -> tuple[str, str] | None:
    """(top folder, tree id) of everything that isn't ignored, without touching the real index."""
    try:
        top = _git(cwd, "rev-parse", "--show-toplevel")
        index = Path(_git(top, "rev-parse", "--absolute-git-dir")) / "index"
        with tempfile.TemporaryDirectory() as tmp:
            mine = Path(tmp) / "index"
            if index.exists():
                shutil.copy(index, mine)
            env = os.environ | {"GIT_INDEX_FILE": str(mine)}
            _git(top, "add", "-A", env=env)
            return top, _git(top, "write-tree", env=env)
    except (OSError, subprocess.SubprocessError):
        return None


def since(before) -> str:
    """A short list of files with lines added and removed, or "" if nothing changed."""
    after = before and snapshot(before[0])
    if not after or after[1] == before[1]:
        return ""
    try:
        rows = [r.split("\t", 2) for r in _git(after[0], "diff", "--numstat", before[1], after[1]).splitlines()]
    except (OSError, subprocess.SubprocessError):
        return ""
    head = f"{len(rows)} file{'s' if len(rows) != 1 else ''} changed"
    body = [f"  {name}  " + ("binary" if a == "-" else f"+{a} −{d}") for a, d, name in rows[:12]]
    if len(rows) > 12:
        body.append(f"  … and {len(rows) - 12} more")
    return "\n".join([head, *body])
