"""Providers: thin wrappers around the locally installed `claude` and `codex` CLIs.

No API keys are used. Each provider spawns the CLI in headless/JSON mode with
whatever login the CLI already has (subscription / desktop-app auth) and
normalises its output into a small set of Events.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
import json
import os
import re
import shutil
import time
from dataclasses import dataclass, field
from typing import AsyncIterator, Optional

LIMIT_RE = re.compile(
    r"(usage limit|rate[ -]?limit|limit reached|hit your limit|quota|too many requests|"
    r"\b429\b|overloaded|credit balance|out of (?:usage|credits)|try again (?:at|in|later))",
    re.I,
)

EFFORTS = ["low", "medium", "high", "xhigh", "max"]
CONFIG: dict = {}  # filled from Settings by the app (local server urls, context size, temperature)


@dataclass
class Event:
    # kind: session | text | tool | usage | ratelimit | limit | error | done
    kind: str
    text: str = ""
    data: dict = field(default_factory=dict)


def _is_warning(msg: str) -> bool:
    """Codex notices that are not failures (e.g. unknown-model metadata) — the turn still runs."""
    m = (msg or "").lower()
    return "model metadata for" in m or "fallback metadata" in m


def _classify_error(msg: str, data: Optional[dict] = None) -> Event:
    kind = "limit" if LIMIT_RE.search(msg or "") else "error"
    return Event(kind, (msg or "unknown error").strip(), data or {})


def _tool_summary(name: str, inp: dict) -> str:
    for key in ("command", "file_path", "path", "pattern", "url", "query", "description"):
        v = inp.get(key) if isinstance(inp, dict) else None
        if v:
            return f"{name}: {str(v).splitlines()[0][:100]}"
    return name


class Provider:
    key = ""
    label = ""
    binary = ""
    default_model = ""
    color = "#999999"
    local = False

    def available(self) -> bool:
        return shutil.which(self.binary) is not None

    async def models(self) -> list[tuple[str, str]]:  # (id, display)
        return []

    def context_window(self, model: str) -> int:
        return 200_000

    async def stream(self, prompt: str, *, model: str, effort: str, session_id: Optional[str],
                     cwd: str, yolo: bool, memory: str = "", memory_dir: str = "",
                     extra_dirs: tuple = (), images: tuple = ()) -> AsyncIterator[Event]:
        raise NotImplementedError
        yield  # pragma: no cover

    # -- shared subprocess plumbing -------------------------------------------------
    async def _run(self, argv: list[str], prompt: str, cwd: str, env: Optional[dict] = None) -> AsyncIterator[tuple[str, str]]:
        """Yield ('out', line) for stdout lines, then ('rc', '<code>') and ('err', stderr)."""
        proc = await asyncio.create_subprocess_exec(
            *argv, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, cwd=cwd, limit=1 << 25,
            env={**os.environ, **env} if env else None,
        )
        err_task = asyncio.create_task(proc.stderr.read())
        try:
            proc.stdin.write(prompt.encode())
            await proc.stdin.drain()
            proc.stdin.close()
            while True:
                line = await proc.stdout.readline()
                if not line:
                    break
                yield "out", line.decode("utf-8", "replace").strip()
            rc = await proc.wait()
            yield "rc", str(rc)
            yield "err", (await err_task).decode("utf-8", "replace")
        finally:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
                await proc.wait()
            if not err_task.done():
                err_task.cancel()


class ClaudeProvider(Provider):
    key = "claude"
    label = "Claude"
    binary = "claude"
    default_model = "claude-sonnet-5-5"
    color = "#d97757"

    MODELS = [
        ("claude-fable-5-2", "Fable 5.2"),
        ("claude-opus-5-5", "Opus 5.5"),
        ("claude-sonnet-5-5", "Sonnet 5.5"),
        ("claude-haiku-5-5", "Haiku 5.5"),
    ]

    async def models(self):
        return list(self.MODELS)

    def context_window(self, model: str) -> int:
        return 1_000_000 if "[1m]" in model else 200_000

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        argv = [self.binary, "-p", "--output-format", "stream-json", "--verbose",
                "--include-partial-messages"]
        if memory:
            argv += ["--append-system-prompt", memory]
        for d in [memory_dir, *extra_dirs]:
            if d:  # memory dir: read transcripts / append notes; extra dirs: section-wide project folders
                argv += [f"--add-dir={d}"]
        if model:
            argv += ["--model", model]
        if effort:
            argv += ["--effort", effort]
        argv += ["--dangerously-skip-permissions"] if yolo else ["--permission-mode", "acceptEdits"]
        if session_id:
            argv += ["--resume", session_id]
        if images:  # send the pixels themselves (a file path would need Read permission)
            from .media import encode_image
            blocks = []
            for im in images:
                try:
                    mt, data = await asyncio.to_thread(encode_image, im)
                    blocks.append({"type": "image", "source": {"type": "base64", "media_type": mt, "data": data}})
                except Exception:
                    continue
            if blocks:
                argv += ["--input-format", "stream-json"]
                prompt = json.dumps({"type": "user", "message": {"role": "user",
                                     "content": blocks + [{"type": "text", "text": prompt}]}}) + "\n"

        done = False
        async for tag, val in self._run(argv, prompt, cwd):
            if tag == "out":
                try:
                    e = json.loads(val)
                except json.JSONDecodeError:
                    continue
                t = e.get("type")
                if t == "system" and e.get("subtype") == "init":
                    yield Event("session", e.get("session_id", ""), {"model": e.get("model", "")})
                elif t == "stream_event":
                    ev = e.get("event", {})
                    if ev.get("type") == "content_block_delta":
                        d = ev.get("delta", {})
                        if d.get("type") == "text_delta":
                            yield Event("text", d.get("text", ""))
                elif t == "assistant":
                    for b in e.get("message", {}).get("content", []):
                        if b.get("type") == "tool_use":
                            yield Event("tool", _tool_summary(b.get("name", "tool"), b.get("input", {})))
                elif t == "rate_limit_event":
                    info = e.get("rate_limit_info", {})
                    yield Event("ratelimit", data=info)
                    if info.get("status") not in (None, "allowed", "allowed_warning"):
                        yield Event("limit", f"Claude {info.get('rateLimitType', 'usage')} limit reached",
                                    {"resetsAt": info.get("resetsAt")})
                elif t == "result":
                    done = True
                    if e.get("is_error"):
                        yield _classify_error(e.get("result", ""))
                    else:
                        yield Event("done", data={
                            "usage": e.get("usage", {}), "cost": e.get("total_cost_usd"),
                            "modelUsage": e.get("modelUsage", {}),
                        })
            elif tag == "rc" and val != "0" and not done:
                pass
            elif tag == "err" and not done and val.strip():
                yield _classify_error(val)
                done = True
        if not done:
            yield Event("error", "claude exited without a result")


class CodexProvider(Provider):
    key = "codex"
    label = "Codex"
    binary = "codex"
    default_model = ""  # use whatever ~/.codex/config.toml says
    color = "#74aa9c"

    def __init__(self):
        self._catalog: Optional[list[dict]] = None

    async def _load_catalog(self) -> list[dict]:
        if self._catalog is None:
            try:
                p = await asyncio.create_subprocess_exec(
                    self.binary, "debug", "models", stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL)
                out, _ = await asyncio.wait_for(p.communicate(), 15)
                self._catalog = [m for m in json.loads(out).get("models", [])
                                 if m.get("visibility", "list") == "list"]
            except Exception:
                self._catalog = []
        return self._catalog

    @staticmethod
    def _extra_slugs() -> list[str]:
        """Models the installed Codex knows about that `codex debug models` doesn't list
        (e.g. the one set in ~/.codex/config.toml, or in the app's cached catalogs)."""
        import re
        home = Path.home() / ".codex"
        out: list[str] = []
        try:
            m = re.search(r'^\s*model\s*=\s*"([^"]+)"', (home / "config.toml").read_text(), re.M)
            if m:
                out.append(m.group(1))
        except OSError:
            pass
        for f in sorted(home.glob("models_cache*.json")):
            try:
                for m in json.loads(f.read_text()).get("models", []):
                    if m.get("visibility", "list") == "list" and m.get("slug"):
                        out.append(m["slug"])
            except (OSError, ValueError):
                pass
        return out

    async def models(self):
        got = [(m["slug"], m.get("display_name", m["slug"])) for m in await self._load_catalog()]
        have = {k for k, _ in got}
        extra = []
        for slug in self._extra_slugs():
            if slug not in have:
                have.add(slug)
                extra.append((slug, slug))
        return extra + got  # the configured / newest model first

    def context_window(self, model: str) -> int:
        for m in self._catalog or []:
            if m.get("slug") == model and m.get("context_window"):
                return int(m["context_window"])
        return 272_000

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        argv = [self.binary, "exec"]
        if session_id:
            argv += ["resume"]
        argv += ["--json", "--skip-git-repo-check"]
        if model:
            argv += ["-m", model]
        if effort:
            argv += ["-c", f'model_reasoning_effort="{effort}"']
        if memory:  # TOML basic string == JSON string
            argv += ["-c", f"developer_instructions={json.dumps(memory)}"]
        roots = [d for d in [memory_dir, *extra_dirs] if d]
        if roots and not yolo:  # let the sandbox write notes / edit every project folder in scope
            argv += ["-c", f"sandbox_workspace_write.writable_roots={json.dumps(roots)}"]
        if yolo:
            argv += ["--dangerously-bypass-approvals-and-sandbox"]
        else:  # set via config so it also applies when resuming a thread
            argv += ["-c", 'sandbox_mode="workspace-write"']
        for im in images:  # -i is variadic, so end the options with "--" before the prompt
            argv += ["-i", str(im)]
        if images:
            argv += ["--"]
        if session_id:
            argv += [session_id]
        argv += ["-"]

        done = False
        async for tag, val in self._run(argv, prompt, cwd):
            if tag == "out":
                try:
                    e = json.loads(val)
                except json.JSONDecodeError:
                    continue
                t = e.get("type", "")
                if t == "thread.started":
                    yield Event("session", e.get("thread_id", ""))
                elif t == "item.completed":
                    it = e.get("item", {})
                    it_t = it.get("type")
                    if it_t == "agent_message":
                        yield Event("text", it.get("text", ""))
                    elif it_t == "command_execution":
                        yield Event("tool", "shell: " + str(it.get("command", ""))[:100])
                    elif it_t == "file_change":
                        files = ", ".join(c.get("path", "") for c in it.get("changes", []))[:100]
                        yield Event("tool", f"edit: {files}")
                    elif it_t in ("mcp_tool_call", "web_search"):
                        yield Event("tool", f"{it_t}: {it.get('tool') or it.get('query') or ''}"[:100])
                    elif it_t == "error":
                        if not _is_warning(it.get("message", "")):
                            yield _classify_error(it.get("message", ""))
                            done = True
                elif t == "turn.completed":
                    done = True
                    yield Event("done", data={"usage": e.get("usage", {})})
                elif t in ("turn.failed", "error"):
                    msg = e.get("message") or e.get("error", {}).get("message") or json.dumps(e)
                    if _is_warning(msg):
                        continue
                    if not done:
                        yield _classify_error(msg)
                    done = True
            elif tag == "err" and not done and val.strip():
                yield _classify_error(val)
                done = True
        if not done:
            yield Event("error", "codex exited without a result")


PROVIDERS: dict[str, Provider] = {"claude": ClaudeProvider(), "codex": CodexProvider()}


from .local import EXTRA  # noqa: E402  (needs the classes above)

PROVIDERS.update({p.key: p for p in EXTRA})
CLOUD_PAIR = ("claude", "codex")  # the only two that hand over to each other automatically
ALIASES = {"chatgpt": "codex", "openai": "codex", "agy": "antigravity", "lms": "lmstudio", "llama": "llamacpp",
           "llama.cpp": "llamacpp", "google": "gemini"}


def other(key: str) -> str:
    return "codex" if key == "claude" else "claude"


def reset_clock(epoch: Optional[float]) -> str:
    if not epoch:
        return ""
    return time.strftime("%H:%M", time.localtime(epoch))
