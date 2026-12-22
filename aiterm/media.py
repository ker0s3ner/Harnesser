"""Rendering helpers: LaTeX -> image/unicode, half-block images, video frames, media detection."""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import AsyncIterator, Optional

from PIL import Image as PILImage
from rich.text import Text

CACHE = Path(tempfile.gettempdir()) / "aiterm-cache"
CACHE.mkdir(exist_ok=True)

IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff"}
VIDEO_EXT = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}

# ---------------------------------------------------------------- LaTeX ----------
DISPLAY_RE = re.compile(r"\$\$(.+?)\$\$|\\\[(.+?)\\\]", re.S)
INLINE_RE = re.compile(r"(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\d$])")


def split_math(text: str) -> list[tuple[str, str]]:
    """Split text into [('md', ...), ('math', tex), ...] on display-math blocks.

    Inline $...$ with real math content is converted to unicode in the markdown parts.
    Fenced code blocks are left untouched.
    """
    parts: list[tuple[str, str]] = []
    # protect fenced code
    chunks = re.split(r"(```.*?```)", text, flags=re.S)
    buf = ""
    for ch in chunks:
        if ch.startswith("```"):
            buf += ch
            continue
        pos = 0
        for m in DISPLAY_RE.finditer(ch):
            buf += _inline_math(ch[pos:m.start()])
            if buf.strip():
                parts.append(("md", buf))
            buf = ""
            parts.append(("math", (m.group(1) or m.group(2)).strip()))
            pos = m.end()
        buf += _inline_math(ch[pos:])
    if buf.strip():
        parts.append(("md", buf))
    return parts or [("md", text)]


def _inline_math(s: str) -> str:
    def conv(m: re.Match) -> str:
        body = m.group(1)
        if not re.search(r"[\\^_=]", body):
            return m.group(0)  # probably currency / prose
        return "`" + tex_to_unicode(body) + "`"
    return INLINE_RE.sub(conv, s)


def tex_to_unicode(tex: str) -> str:
    try:
        from pylatexenc.latex2text import LatexNodes2Text
        out = LatexNodes2Text().latex_to_text("$" + tex + "$")
        out = out.replace("$", "")
    except Exception:
        out = tex
    sup = str.maketrans("0123456789+-=()n", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ")
    sub = str.maketrans("0123456789+-=()", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎")
    out = re.sub(r"\^\{?([0-9+\-=()n]+)\}?", lambda m: m.group(1).translate(sup), out)
    out = re.sub(r"_\{?([0-9+\-=()]+)\}?", lambda m: m.group(1).translate(sub), out)
    return out


def _clean_tex(tex: str) -> list[str]:
    tex = re.sub(r"\\(begin|end)\{[^}]*\}", "", tex)
    tex = re.sub(r"\\label\{[^}]*\}|\\nonumber|&", "", tex)
    return [ln.strip() for ln in re.split(r"\\\\", tex) if ln.strip()]


def render_math_sync(tex: str, color: str = "#e8e8e8", size: int = 22) -> list[Path]:
    """Render LaTeX (matplotlib mathtext subset) to PNG files, one per line. [] on failure."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    out: list[Path] = []
    for line in _clean_tex(tex):
        key = hashlib.sha1(f"{line}|{color}|{size}".encode()).hexdigest()[:16]
        path = CACHE / f"math-{key}.png"
        if not path.exists():
            fig = plt.figure(figsize=(0.01, 0.01))
            try:
                fig.text(0, 0, f"${line}$", color=color, fontsize=size)
                fig.savefig(path, dpi=200, transparent=True, bbox_inches="tight", pad_inches=0.08)
            except Exception:
                plt.close(fig)
                return []
            plt.close(fig)
        out.append(path)
    return out


async def render_math(tex: str) -> list[Path]:
    return await asyncio.to_thread(render_math_sync, tex)


# ------------------------------------------------------------ half-block ----------
def halfblock(img: PILImage.Image, width: int = 24) -> Text:
    """Render a PIL image as truecolor half-block Text (2 pixels per cell vertically)."""
    img = img.convert("RGBA")
    w, h = img.size
    height = max(2, int(h * width / w) // 2 * 2)
    img = img.resize((width, height), PILImage.LANCZOS)
    px = img.load()
    t = Text(no_wrap=True)
    for y in range(0, height, 2):
        for x in range(width):
            tr, tg, tb, ta = px[x, y]
            br, bg, bb, ba = px[x, y + 1]
            top, bot = ta > 40, ba > 40
            if top and bot:
                t.append("▀", style=f"rgb({tr},{tg},{tb}) on rgb({br},{bg},{bb})")
            elif top:
                t.append("▀", style=f"rgb({tr},{tg},{tb})")
            elif bot:
                t.append("▄", style=f"rgb({br},{bg},{bb})")
            else:
                t.append(" ")
        if y + 2 < height:
            t.append("\n")
    return t


# ---------------------------------------------------------------- media ----------
_MEDIA_RE = re.compile(
    r"!\[[^\]]*\]\(([^)\s]+)\)|(?<![\w/.~-])((?:~|/|\./|\.\./)?[\w./~ -]*?[\w-]+\.(?:%s))(?![\w])"
    % "|".join(e.strip(".") for e in sorted(IMAGE_EXT | VIDEO_EXT)),
    re.I,
)


def find_media(text: str, cwd: str) -> list[Path]:
    """Existing local image/video files referenced in text (markdown image syntax or bare paths)."""
    found: list[Path] = []
    for m in _MEDIA_RE.finditer(text):
        raw = (m.group(1) or m.group(2) or "").strip()
        if not raw or "://" in raw:
            continue
        p = Path(os.path.expanduser(raw))
        if not p.is_absolute():
            p = Path(cwd) / p
        try:
            p = p.resolve()
        except OSError:
            continue
        if p.suffix.lower() in IMAGE_EXT | VIDEO_EXT and p.is_file() and p not in found:
            found.append(p)
    return found[:6]


def kind_of(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in IMAGE_EXT:
        return "image"
    if ext in VIDEO_EXT:
        return "video"
    if ext in {".md", ".markdown"}:
        return "markdown"
    if ext in {".tex", ".latex"}:
        return "latex"
    return "text"


# ---------------------------------------------------------------- video ----------
async def probe_video(path: Path) -> Optional[tuple[int, int, float]]:
    if not shutil.which("ffprobe"):
        return None
    p = await asyncio.create_subprocess_exec(
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,avg_frame_rate", "-of", "csv=p=0", str(path),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    out, _ = await p.communicate()
    try:
        w, h, fr = out.decode().strip().split(",")[:3]
        a, b = fr.split("/")
        return int(w), int(h), (float(a) / float(b)) if float(b) else 24.0
    except Exception:
        return None


async def video_frames(path: Path, width: int = 480, fps: int = 12) -> AsyncIterator[PILImage.Image]:
    """Yield decoded RGB frames via ffmpeg rawvideo pipe."""
    info = await probe_video(path)
    if not info:
        return
    w, h, _ = info
    tw = width - width % 2
    th = max(2, round(h * tw / w / 2) * 2)
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-v", "quiet", "-i", str(path), "-vf", f"fps={fps},scale={tw}:{th}",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    size = tw * th * 3
    try:
        while True:
            try:
                buf = await proc.stdout.readexactly(size)
            except asyncio.IncompleteReadError:
                break
            yield PILImage.frombytes("RGB", (tw, th), buf)
    finally:
        if proc.returncode is None:
            proc.kill()
        await proc.wait()


def encode_image(path, max_side: int = 1568) -> tuple[str, str]:
    """-> (media_type, base64) for sending an image natively; downsizes big images."""
    import base64
    import io
    img = PILImage.open(path)
    img.load()
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side), PILImage.LANCZOS)
    buf = io.BytesIO()
    if img.mode in ("RGBA", "LA", "P"):
        img.convert("RGBA").save(buf, "PNG")
        mt = "image/png"
    else:
        img.convert("RGB").save(buf, "JPEG", quality=90)
        mt = "image/jpeg"
        if buf.tell() > 4_500_000:  # keep well under the API limit
            buf = io.BytesIO()
            img.convert("RGB").save(buf, "JPEG", quality=70)
    return mt, base64.b64encode(buf.getvalue()).decode()
