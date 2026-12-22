"""More backends: Gemini, Antigravity, OpenCode, Qwen Code, and local models (Ollama, LM Studio, llama.cpp).

Everything is discovered on this machine: a provider only shows up when its program is installed, and local
models are the ones actually downloaded here. Local models answer in chat only (they don't run tools).
"""
from __future__ import annotations

import asyncio
import atexit
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from .providers import CONFIG, Event, Provider, _classify_error, _tool_summary

HOME = Path.home()


# ------------------------------------------------------------------ helpers --------
def _get_json(url: str, timeout: float = 0.6):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.load(r)
    except (OSError, ValueError):
        return None


async def _sse_lines(url: str, body: dict):
    """POST json, yield response lines. The blocking socket lives in a thread; closing it cancels."""
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue()
    box: dict = {}

    def put(item):
        try:
            loop.call_soon_threadsafe(q.put_nowait, item)
        except RuntimeError:  # the app has already shut down
            pass

    def run():
        try:
            req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=600) as r:
                box["r"] = r
                for line in r:
                    put(("line", line.decode("utf-8", "replace").strip()))
        except urllib.error.HTTPError as e:
            put(("err", f"HTTP {e.code}: {e.read()[:400].decode('utf-8', 'replace')}"))
        except Exception as e:  # noqa: BLE001 - reported to the chat
            put(("err", str(e)))
        put(("end", ""))

    threading.Thread(target=run, daemon=True).start()
    try:
        while True:
            tag, val = await q.get()
            if tag == "end":
                return
            yield tag, val
    finally:
        r = box.get("r")
        if r is not None:
            try:
                r.fp.raw._sock.shutdown(socket.SHUT_RDWR)
            except Exception:  # noqa: BLE001
                pass


async def _capture(*argv: str, timeout: float = 20) -> tuple[int, str]:
    try:
        p = await asyncio.create_subprocess_exec(*argv, stdin=asyncio.subprocess.DEVNULL,
                                                 stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    except OSError as e:
        return 127, str(e)
    try:
        out, _ = await asyncio.wait_for(p.communicate(), timeout)
    except asyncio.TimeoutError:
        p.kill()
        await p.wait()
        return 124, "timed out"
    return p.returncode, out.decode("utf-8", "replace")


def _b64(path: str) -> tuple[str, str]:
    from .media import encode_image
    return encode_image(path)


# ------------------------------------------------------------------ Ollama ---------
class OllamaProvider(Provider):
    key, label, binary, color = "ollama", "Ollama", "ollama", "#e8e8e8"
    local = True

    @property
    def url(self) -> str:
        return str(CONFIG.get("ollama_url") or "http://127.0.0.1:11434").rstrip("/")

    def installed_models(self) -> list[str]:
        tags = _get_json(self.url + "/api/tags")
        if tags:
            return [m["name"] for m in tags.get("models", [])]
        # server not running: read what's on disk
        root = Path(os.environ.get("OLLAMA_MODELS", HOME / ".ollama" / "models")) / "manifests"
        out = []
        for f in sorted(root.glob("*/*/*/*")):
            host, ns, name, tag = f.relative_to(root).parts
            if name.startswith(".") or tag.startswith("."):
                continue
            prefix = "" if (host, ns) == ("registry.ollama.ai", "library") else (
                f"{ns}/" if host == "registry.ollama.ai" else f"{host}/{ns}/")
            out.append(f"{prefix}{name}:{tag}")
        return out

    async def models(self):
        return [(m, m) for m in await asyncio.to_thread(self.installed_models)]

    def context_window(self, model: str) -> int:
        return int(CONFIG.get("local_ctx") or 8192)

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        if not model:
            have = await asyncio.to_thread(self.installed_models)
            if not have:
                yield Event("error", "Ollama has no models yet — try  !ollama pull qwen3")
                return
            model = have[0]
        msg: dict = {"role": "user", "content": prompt}
        if images:
            msg["images"] = [(await asyncio.to_thread(_b64, i))[1] for i in images]
        messages = ([{"role": "system", "content": memory}] if memory else []) + [msg]
        body = {"model": model, "messages": messages, "stream": True,
                "options": {"num_ctx": self.context_window(model),
                            "temperature": float(CONFIG.get("temperature", 0.7))}}
        async for tag, val in _sse_lines(self.url + "/api/chat", body):
            if tag == "err":
                hint = "  (is Ollama running? try  !open -a Ollama)" if "refused" in val.lower() else ""
                yield Event("error", val + hint)
                return
            try:
                e = json.loads(val)
            except ValueError:
                continue
            if e.get("error"):
                yield Event("error", e["error"])
                return
            text = e.get("message", {}).get("content", "")
            if text:
                yield Event("text", text)
            if e.get("done"):
                yield Event("done", data={"usage": {"input_tokens": e.get("prompt_eval_count", 0),
                                                    "output_tokens": e.get("eval_count", 0)}})
                return
        yield Event("error", "Ollama closed the connection early")


# ------------------------------------------------------- OpenAI-compatible ---------
class OpenAILocal(Provider):
    local = True

    async def base(self, model: str) -> str:
        raise NotImplementedError

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        try:
            if not model:
                have = await self.models()
                model = have[0][0] if have else ""
            base = await self.base(model)
        except RuntimeError as e:
            yield Event("error", str(e))
            return
        content: object = prompt
        if images:
            parts = []
            for i in images:
                mt, data = await asyncio.to_thread(_b64, i)
                parts.append({"type": "image_url", "image_url": {"url": f"data:{mt};base64,{data}"}})
            content = parts + [{"type": "text", "text": prompt}]
        messages = ([{"role": "system", "content": memory}] if memory else []) + [{"role": "user", "content": content}]
        body = {"model": model, "messages": messages, "stream": True, "stream_options": {"include_usage": True},
                "temperature": float(CONFIG.get("temperature", 0.7))}
        usage: dict = {}
        got = False
        async for tag, val in _sse_lines(base + "/v1/chat/completions", body):
            if tag == "err":
                yield Event("error", val)
                return
            if not val.startswith("data:"):
                continue
            val = val[5:].strip()
            if val == "[DONE]":
                break
            try:
                e = json.loads(val)
            except ValueError:
                continue
            if e.get("usage"):
                usage = {"input_tokens": e["usage"].get("prompt_tokens", 0),
                         "output_tokens": e["usage"].get("completion_tokens", 0)}
            for c in e.get("choices") or []:
                text = c.get("delta", {}).get("content")
                if text:
                    got = True
                    yield Event("text", text)
        yield Event("done", data={"usage": usage}) if got else Event("error", f"{self.label} returned no text")


class LMStudioProvider(OpenAILocal):
    key, label, binary, color = "lmstudio", "LM Studio", "lms", "#8b8fe8"

    @property
    def url(self) -> str:
        return str(CONFIG.get("lmstudio_url") or "http://127.0.0.1:1234").rstrip("/")

    def available(self) -> bool:
        return bool(shutil.which("lms")) or (HOME / ".lmstudio").is_dir()

    def _list(self) -> list[str]:
        got = _get_json(self.url + "/v1/models")
        if got:
            return [m["id"] for m in got.get("data", []) if "embed" not in m["id"]]
        root = HOME / ".lmstudio" / "models"
        return [f"{d.parent.name}/{d.name}" for d in sorted(root.glob("*/*")) if d.is_dir()]

    async def models(self):
        return [(m, m.split("/")[-1]) for m in await asyncio.to_thread(self._list)]

    async def base(self, model: str) -> str:
        if not await asyncio.to_thread(_get_json, self.url + "/v1/models"):
            raise RuntimeError("LM Studio's server is off — start it with  !lms server start  (or in the LM Studio app)")
        return self.url


class LlamaCppProvider(OpenAILocal):
    """GGUF files on this machine. Uses a running llama-server, or starts a private one for the chosen file."""
    key, label, binary, color = "llamacpp", "llama.cpp", "llama-server", "#c9a26b"
    _proc: subprocess.Popen | None = None
    _file = ""
    _port = 0

    @staticmethod
    def files() -> dict[str, str]:
        roots = [HOME / ".lmstudio" / "models", HOME / "Library" / "Caches" / "llama.cpp",
                 HOME / ".cache" / "llama.cpp", HOME / ".cache" / "huggingface" / "hub", HOME / "models"]
        out: dict[str, str] = {}
        for r in roots:
            if r.is_dir():
                for f in sorted(r.rglob("*.gguf")):
                    if "mmproj" not in f.name.lower() and not re.search(r"-0000[2-9]-of-", f.name):
                        out.setdefault(f.stem, str(f))
        return out

    async def models(self):
        return [(k, k) for k in await asyncio.to_thread(self.files)]

    def context_window(self, model: str) -> int:
        return int(CONFIG.get("local_ctx") or 8192)

    def stop(self) -> None:
        p, self._proc = self._proc, None
        if p and p.poll() is None:
            p.terminate()
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()

    async def base(self, model: str) -> str:
        url = str(CONFIG.get("llamacpp_url") or "")
        if url and await asyncio.to_thread(_get_json, url.rstrip("/") + "/v1/models"):
            return url.rstrip("/")
        path = self.files().get(model)
        if not path:
            raise RuntimeError(f"no GGUF file called {model} on this machine")
        if not (self._proc and self._proc.poll() is None and self._file == path):
            self.stop()
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                self._port = s.getsockname()[1]
            self._proc = subprocess.Popen(
                [self.binary, "-m", path, "--host", "127.0.0.1", "--port", str(self._port),
                 "-c", str(self.context_window(model))],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self._file = path
        base = f"http://127.0.0.1:{self._port}"
        t0 = time.time()
        while time.time() - t0 < 180:  # loading a large model takes a while
            if self._proc.poll() is not None:
                raise RuntimeError("llama-server exited while loading (model too big, or unsupported)")
            if await asyncio.to_thread(_get_json, base + "/health"):
                return base
            await asyncio.sleep(0.4)
        raise RuntimeError("llama-server did not become ready within 3 minutes")


# ------------------------------------------------------------------ OpenCode -------
class OpenCodeProvider(Provider):
    key, label, binary, color = "opencode", "OpenCode", "opencode", "#f5b942"
    resumes = True

    async def models(self):
        rc, out = await _capture(self.binary, "models")
        return [(m, m) for m in out.split() if rc == 0 and re.fullmatch(r"[\w.-]+/[\w.:/-]+", m)]

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        argv = [self.binary, "run", "--format", "json"]
        if model:
            argv += ["-m", model]
        if session_id:
            argv += ["-s", session_id]
        if effort:
            argv += ["--variant", effort]
        if yolo:
            argv += ["--auto"]
        for i in images:
            argv += [f"--file={i}"]
        if memory and not session_id:
            prompt = f"{memory}\n\n---\n\n{prompt}"
        usage: dict = {}
        sid, got, err = "", False, ""
        async for tag, val in self._run(argv, prompt, cwd):
            if tag == "out":
                try:
                    e = json.loads(val)
                except ValueError:
                    continue
                if e.get("sessionID") and not sid:
                    sid = e["sessionID"]
                    yield Event("session", sid)
                part = e.get("part", {})
                t = e.get("type")
                if t == "text":
                    got = True
                    yield Event("text", part.get("text", ""))
                elif t == "tool_use":
                    yield Event("tool", _tool_summary(part.get("tool", "tool"), part.get("state", {}).get("input", {})))
                elif t == "step_finish":
                    k = part.get("tokens", {})
                    usage = {"input_tokens": k.get("input", 0), "output_tokens": k.get("output", 0)}
                elif t == "error":
                    err = json.dumps(e.get("error"))[:400]
            elif tag == "err":
                err = err or ("" if got else val.strip()[-600:])
        if err:
            yield _classify_error(err)
        else:
            yield Event("done", data={"usage": usage}) if got else Event("error", "opencode returned no text")


# --------------------------------------------------------------- Qwen / Gemini -----
class QwenProvider(Provider):
    key, label, binary, color = "qwen", "Qwen Code", "qwen", "#a970ff"
    resumes = True

    @staticmethod
    def _config() -> dict:
        try:
            return json.loads((HOME / ".qwen" / "settings.json").read_text())
        except (OSError, ValueError):
            return {}

    @staticmethod
    def _ollama_base(cfg: dict) -> str:
        """The base url, when Qwen Code is pointed at an Ollama on this computer."""
        base = str(cfg.get("security", {}).get("auth", {}).get("baseUrl", ""))
        return base if re.match(r"https?://(127\.0\.0\.1|localhost):11434(/|$)", base) else ""

    async def models(self):
        cfg = self._config()
        name = str(cfg.get("model", {}).get("name", ""))
        if self._ollama_base(cfg):  # pointed at Ollama: only the models that are really installed
            return [(m, m) for m in await asyncio.to_thread(OllamaProvider().installed_models)]
        return [(name, name)] if name else [("", "default")]

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        if not model:
            have = await self.models()
            model = have[0][0] if have else ""
        argv = [self.binary, "-o", "stream-json", "--include-partial-messages",
                "--approval-mode", "yolo" if yolo else "auto-edit"]
        if model:
            argv += ["-m", model]
        if session_id:
            argv += ["-r", session_id]
        if memory:
            argv += ["--append-system-prompt", memory]
        for d in [memory_dir, *extra_dirs]:
            if d:
                argv += [f"--include-directories={d}"]
        if images:
            prompt += "\n" + " ".join(f"@{i}" for i in images)
        streamed, done, stderr = False, False, ""
        base = self._ollama_base(self._config())  # a local Ollama ignores the key, but Qwen insists on one
        env = {"OPENAI_API_KEY": "ollama", "OPENAI_BASE_URL": base} if base else None
        async for tag, val in self._run(argv, prompt, cwd, env):
            if tag == "err":
                stderr = val
            if tag != "out":
                continue
            try:
                e = json.loads(val)
            except ValueError:
                continue
            t = e.get("type")
            if t == "system" and e.get("subtype") == "init":
                yield Event("session", e.get("session_id", ""))
            elif t == "stream_event":
                d = e.get("event", {}).get("delta", {})
                if d.get("type") == "text_delta":
                    streamed = True
                    yield Event("text", d.get("text", ""))
            elif t == "assistant":
                for b in e.get("message", {}).get("content", []):
                    if b.get("type") == "tool_use":
                        yield Event("tool", _tool_summary(b.get("name", "tool"), b.get("input", {})))
                    elif b.get("type") == "text" and not streamed and not b.get("text", "").startswith("[API Error"):
                        yield Event("text", b.get("text", ""))
                streamed = False
            elif t == "result":
                done = True
                if e.get("is_error"):
                    yield _classify_error((e.get("error") or {}).get("message") or e.get("result", ""))
                else:
                    yield Event("done", data={"usage": e.get("usage", {})})
        if not done:
            yield _classify_error(stderr.strip()[-600:] or "qwen exited without a result")


class GeminiProvider(Provider):
    key, label, binary, color = "gemini", "Gemini", "gemini", "#4f8df7"

    def signed_in(self) -> bool:
        if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_GENAI_USE_VERTEXAI"):
            return True
        try:
            cfg = json.loads((HOME / ".gemini" / "settings.json").read_text())
        except (OSError, ValueError):
            return False
        return bool(cfg.get("security", {}).get("auth", {}).get("selectedType") or cfg.get("selectedAuthType"))

    async def models(self):
        note = "" if self.signed_in() else " — sign in first: !!gemini"
        return [("", "default" + note)]

    def context_window(self, model: str) -> int:
        return 1_000_000

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        argv = [self.binary, "-o", "stream-json", "--approval-mode", "yolo" if yolo else "auto_edit"]
        if model:
            argv += ["-m", model]
        for d in [memory_dir, *extra_dirs]:
            if d:
                argv += [f"--include-directories={d}"]
        if memory:
            prompt = f"{memory}\n\n---\n\n{prompt}"
        if images:
            prompt += "\n" + " ".join(f"@{i}" for i in images)
        if not self.signed_in():
            yield Event("error", "Gemini isn't signed in — run  !!gemini  once, then try again")
            return
        done, stderr = False, ""
        async for tag, val in self._run(argv, prompt, cwd):
            if tag == "err":
                stderr = val
            if tag != "out":
                continue
            try:
                e = json.loads(val)
            except ValueError:
                continue
            t = e.get("type")
            if t == "message" and e.get("role") == "assistant":
                yield Event("text", e.get("content", ""))
            elif t == "tool_use":
                yield Event("tool", _tool_summary(e.get("tool_name", "tool"), e.get("parameters", {})))
            elif t == "result":
                done = True
                if e.get("status") != "success":
                    yield _classify_error(json.dumps(e.get("error") or e)[:400])
                else:
                    s = e.get("stats", {})
                    yield Event("done", data={"usage": {"input_tokens": s.get("input_tokens", 0),
                                                        "output_tokens": s.get("output_tokens", 0)}})
        if not done:
            yield _classify_error(stderr.strip()[-600:] or "gemini exited without a result")


class AntigravityProvider(Provider):
    key, label, binary, color = "antigravity", "Antigravity", "agy", "#34c3a6"
    resumes = True

    async def models(self):
        rc, out = await _capture(self.binary, "models")
        if rc != 0 or "sign in" in out.lower() or out.lower().startswith("error"):
            return [("", "default — sign in first: !!agy")]
        rows = [ln.split("\t", 1) for ln in out.splitlines() if "\t" in ln]  # "<id>\t<display name>"
        return [(k.strip(), d.strip()) for k, d in rows] or [("", "default")]

    async def stream(self, prompt, *, model, effort, session_id, cwd, yolo, memory="", memory_dir="",
                     extra_dirs=(), images=()):
        if (await self.models())[0][1].startswith("default — sign in"):
            yield Event("error", "Antigravity isn't signed in — run  !!agy  once, then try again")
            return
        if memory and not session_id:
            prompt = f"{memory}\n\n---\n\n{prompt}"
        if images:
            prompt += "\n" + "\n".join(f"Image file: {i}" for i in images)
        argv = [self.binary, "--output-format", "stream-json"]
        argv += ["--dangerously-skip-permissions"] if yolo else ["--mode", "accept-edits"]
        if model:
            argv += ["--model", model]
        if effort:
            argv += ["--effort", effort]
        if session_id:
            argv += ["--conversation", session_id]
        for d in [memory_dir, *extra_dirs]:
            if d:
                argv += [f"--add-dir={d}"]
        argv += [f"--prompt={prompt}"]
        streamed, done, stderr = False, False, ""
        async for tag, val in self._run(argv, "", cwd):
            if tag == "err":
                stderr = val
            if tag != "out":
                continue
            try:
                e = json.loads(val)
            except ValueError:
                continue
            if e.get("event") == "result":
                r = e.get("result", {})
                done = True
                if r.get("conversation_id"):
                    yield Event("session", r["conversation_id"])
                if r.get("status") == "ERROR":
                    yield _classify_error(r.get("error", ""))
                    continue
                if not streamed and r.get("response"):
                    yield Event("text", r["response"])
                yield Event("done", data={"usage": r.get("usage", {})})
            else:
                body = e.get(e.get("event", ""), e)
                delta = body.get("delta") or body.get("text_delta") if isinstance(body, dict) else None
                if isinstance(delta, str) and delta:
                    streamed = True
                    yield Event("text", delta)
        if not done:
            yield _classify_error(stderr.strip()[-600:] or "agy exited without a result")


EXTRA = [GeminiProvider(), AntigravityProvider(), OpenCodeProvider(), OllamaProvider(),
         QwenProvider(), LMStudioProvider(), LlamaCppProvider()]
atexit.register(EXTRA[-1].stop)
