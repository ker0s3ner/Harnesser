// Shows a file as what it is: a spreadsheet, a document, slides, a notebook, a picture, a film, an
// archive or a Claude artifact. The parsers are fetched when a file first needs one.
import DOMPurify from "dompurify";
import { decorate } from "./blocks";
import { esc, render } from "./md";
import { artifact } from "./artifact";
import { load } from "./widget";
import "./viewer.css";

export type Source = {
  name: string;
  bytes(): Promise<Uint8Array>;
  /** The text as it stands in the editor, saved or not. */
  text?: string;
  /** macOS Quick Look, for what can't be drawn here: a PNG as base64. */
  thumbnail?(): Promise<string>;
  browse(url: string): void;
};

export type Kind = "sheet" | "table" | "docx" | "odt" | "slides" | "pdf" | "notebook" | "markdown" | "page" | "react" | "mermaid" | "svg"
  | "image" | "audio" | "video" | "font" | "archive" | "iwork" | "other";

const KINDS: Record<string, Kind> = {
  xlsx: "sheet", xlsm: "sheet", xltx: "sheet", ods: "sheet", csv: "table", tsv: "table",
  docx: "docx", dotx: "docx", odt: "odt", odp: "odt", pptx: "slides", potx: "slides", ppsx: "slides", pdf: "pdf",
  ipynb: "notebook", md: "markdown", markdown: "markdown", html: "page", htm: "page", jsx: "react", tsx: "react",
  mmd: "mermaid", mermaid: "mermaid", svg: "svg",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", ico: "image", avif: "image", bmp: "image", heic: "other", tif: "image", tiff: "image",
  mp3: "audio", wav: "audio", m4a: "audio", aac: "audio", ogg: "audio", flac: "audio", mp4: "video", mov: "video", webm: "video", m4v: "video",
  ttf: "font", otf: "font", woff: "font", woff2: "font",
  zip: "archive", jar: "archive", epub: "archive", whl: "archive", apk: "archive", ipa: "archive", vsix: "archive",
  pages: "iwork", numbers: "iwork", key: "iwork", doc: "other", xls: "other", ppt: "other", rtf: "other", psd: "other", ai: "other",
};
const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", avif: "image/avif", bmp: "image/bmp",
  svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", flac: "audio/flac",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/mp4", ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
};
/** Kinds whose file is text, so the editor can show the source too. */
const TEXT = new Set<Kind>(["table", "notebook", "markdown", "page", "react", "mermaid", "svg"]);

export const extension = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");
export const kindOf = (name: string): Kind => KINDS[extension(name)] ?? "other";
export const isText = (kind: Kind) => TEXT.has(kind);
/** Whether the editor opens it drawn rather than as source. A component is usually being worked on, not shown. */
export const drawnFirst = (kind: Kind) => !TEXT.has(kind) || (kind !== "react" && kind !== "page");
export const LABELS: Partial<Record<Kind, string>> = { sheet: "Spreadsheet", table: "Table", docx: "Document", odt: "Document", slides: "Presentation", pdf: "PDF",
  notebook: "Notebook", markdown: "Document", page: "Web page", react: "Component", mermaid: "Diagram", svg: "Drawing", image: "Picture", audio: "Audio", video: "Video", iwork: "iWork file", archive: "Archive" };

/** CSV and TSV, with quoted cells that hold commas and line breaks. */
export function delimited(text: string, separator?: string, limit = 5000): { rows: string[][]; more: boolean } {
  const head = text.slice(0, text.indexOf("\n") + 1 || text.length);
  const sep = separator ?? ["\t", ";", ","].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= limit) return { rows, more: i < text.length - 1 };
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return { rows, more: false };
}

const letter = (n: number): string => (n >= 26 ? letter(Math.floor(n / 26) - 1) : "") + String.fromCharCode(65 + (n % 26));

/** A grid like a spreadsheet's. Clicking a column's letter sorts by it. */
function grid(box: HTMLElement, rows: string[][], more: boolean) {
  const cols = Math.min(100, rows.reduce((n, r) => Math.max(n, r.length), 0));
  if (!cols) return void (box.innerHTML = '<div class="hint">This sheet is empty.</div>');
  let order = rows.map((_, i) => i), sorted = -1, down = false;
  const number = (s: string) => /^\s*[-+]?[$€£]?\d[\d,]*(\.\d+)?\s*[%€]?\s*$/.test(s);
  const draw = () => {
    box.innerHTML = `<div class="grid"><table><thead><tr><th></th>${Array.from({ length: cols }, (_, c) => `<th data-c="${c}">${letter(c)}${c === sorted ? (down ? " ↓" : " ↑") : ""}</th>`).join("")}</tr></thead><tbody>${
      order.map((r) => `<tr><th>${r + 1}</th>${Array.from({ length: cols }, (_, c) => { const v = rows[r][c] ?? ""; return `<td${number(v) ? ' class="n"' : ""} title="${v.length > 40 ? esc(v.slice(0, 2000)) : ""}">${esc(v)}</td>`; }).join("")}</tr>`).join("")
    }</tbody></table></div>${more ? '<p class="cut">Only the first part is shown.</p>' : ""}`;
  };
  box.onclick = (e) => {
    const head = (e.target as HTMLElement).closest<HTMLElement>("th[data-c]");
    if (!head) return;
    const c = +head.dataset.c!;
    down = sorted === c && !down;
    sorted = c;
    const value = (r: number) => rows[r][c] ?? "";
    // the first row is left in place: it is nearly always the headings
    order = [0, ...rows.map((_, i) => i).slice(1).sort((a, b) => {
      const x = value(a), y = value(b);
      if (!x || !y) return !x && !y ? 0 : !x ? 1 : -1; // empty cells stay at the bottom either way
      const n = number(x) && number(y) ? parseFloat(x.replace(/[^\d.-]/g, "")) - parseFloat(y.replace(/[^\d.-]/g, "")) : x.localeCompare(y, undefined, { numeric: true });
      return down ? -n : n;
    })];
    const at = box.querySelector(".grid")!.scrollLeft;
    draw();
    box.querySelector(".grid")!.scrollLeft = at;
  };
  draw();
}

function workbook(box: HTMLElement, sheets: { name: string; rows: string[][]; more: boolean }[]) {
  if (!sheets.length) return void (box.innerHTML = '<div class="hint">This workbook has no sheets.</div>');
  box.innerHTML = `<div class="gridhost"></div>${sheets.length > 1 ? `<div class="sheettabs">${sheets.map((s, i) => `<button data-s="${i}">${esc(s.name)}</button>`).join("")}</div>` : ""}`;
  const show = (i: number) => {
    box.querySelectorAll<HTMLElement>("[data-s]").forEach((b) => b.classList.toggle("on", +b.dataset.s! === i));
    grid(box.querySelector(".gridhost")!, sheets[i].rows, sheets[i].more);
  };
  box.querySelectorAll<HTMLElement>("[data-s]").forEach((b) => b.addEventListener("click", () => show(+b.dataset.s!)));
  show(0);
}

/** A page of prose on paper, from markdown or a converted document. */
function paper(box: HTMLElement, html: string, markdown: boolean) {
  box.innerHTML = `<div class="paper msg ai doc">${markdown ? html : DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "iframe"], FORBID_ATTR: ["style"] })}</div>`;
  if (markdown) decorate(box.firstElementChild as HTMLElement, { preview: () => {} });
}

async function pdf(box: HTMLElement, bytes: Uint8Array) {
  // the legacy build also runs in the older WebKit of an older macOS
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  const doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  box.innerHTML = '<div class="pages"></div>';
  const pages = box.firstElementChild as HTMLElement;
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  // pages are drawn as they come into view, so a long book opens at once
  const near = new IntersectionObserver((seen) => {
    for (const s of seen) {
      if (!s.isIntersecting) continue;
      near.unobserve(s.target);
      const holder = s.target as HTMLElement;
      void doc.getPage(+holder.dataset.page!).then(async (page) => {
        const view = page.getViewport({ scale: 1 }), scale = (Math.max(holder.clientWidth, 300) / view.width) * Math.min(devicePixelRatio, 2);
        const sized = page.getViewport({ scale }), canvas = document.createElement("canvas");
        canvas.width = sized.width;
        canvas.height = sized.height;
        holder.style.aspectRatio = `${view.width} / ${view.height}`;
        holder.append(canvas);
        await page.render({ canvas, viewport: sized }).promise;
      });
    }
  }, { rootMargin: "800px" });
  for (let n = 1; n <= doc.numPages; n++) {
    const holder = document.createElement("div");
    holder.className = "page";
    holder.dataset.page = String(n);
    holder.style.aspectRatio = `${first.width} / ${first.height}`;
    pages.append(holder);
    near.observe(holder);
  }
}

function notebook(box: HTMLElement, text: string) {
  const book = JSON.parse(text);
  const joined = (s: unknown) => (Array.isArray(s) ? s.join("") : String(s ?? ""));
  const language = String(book.metadata?.language_info?.name ?? "python").replace(/[^\w+-]/g, "");
  const fence = (s: string, lang: string) => { const ticks = "`".repeat(Math.max(3, ...(s.match(/`+/g) ?? []).map((t) => t.length + 1))); return render(`${ticks}${lang}\n${s}\n${ticks}`); };
  const output = (o: any): string => {
    if (o.output_type === "stream") return `<pre class="out">${esc(joined(o.text))}</pre>`;
    if (o.output_type === "error") return `<pre class="out bad">${esc(joined(o.traceback).replace(/\x1b\[[0-9;]*m/g, "") || `${o.ename}: ${o.evalue}`)}</pre>`;
    const data = o.data ?? {}, picture = ["image/png", "image/jpeg"].find((t) => data[t]);
    if (picture) return `<img class="out" alt="Output" src="data:${picture};base64,${esc(joined(data[picture]).replace(/\s/g, ""))}">`;
    if (data["text/html"]) return `<div class="out">${DOMPurify.sanitize(joined(data["text/html"]), { FORBID_TAGS: ["style", "form", "iframe"], FORBID_ATTR: ["style"] })}</div>`;
    return data["text/plain"] ? `<pre class="out">${esc(joined(data["text/plain"]))}</pre>` : "";
  };
  paper(box, (book.cells ?? []).slice(0, 500).map((c: any) => c.cell_type === "markdown" ? `<section>${render(joined(c.source))}</section>`
    : c.cell_type === "code" ? `<section class="cell">${fence(joined(c.source), language)}${(c.outputs ?? []).map(output).join("")}</section>`
    : `<section><pre>${esc(joined(c.source))}</pre></section>`).join("") || '<p class="none">This notebook is empty.</p>', false);
  decorate(box.firstElementChild as HTMLElement, { preview: () => {} });
}

const hint = (title: string, text: string) => `<div class="hint"><b>${esc(title)}</b><span>${esc(text)}</span></div>`;

/** Draws the file into `box`. Throws nothing: what goes wrong is said where the file would be. */
export async function view(box: HTMLElement, source: Source): Promise<void> {
  const kind = kindOf(source.name), ext = extension(source.name);
  const text = async () => source.text ?? new TextDecoder().decode(await source.bytes());
  box.className = `viewer view-${kind}`;
  box.onclick = null;
  box.innerHTML = hint(source.name, "Opening…");
  const quicklook = async (why: string) => {
    const png = await source.thumbnail?.().catch(() => "");
    box.innerHTML = png ? `<div class="picture"><img alt="${esc(source.name)}" src="data:image/png;base64,${png}"></div>` : hint(source.name, why);
  };
  const picture = (url: string) => (box.innerHTML = `<div class="picture"><img alt="${esc(source.name)}" src="${url}"></div>`);
  const url = async () => {
    const { dataUrl } = await import("./office");
    return dataUrl(await source.bytes(), MIME[ext] ?? "application/octet-stream");
  };
  try {
    if (kind === "table") {
      const { rows, more } = delimited(await text(), ext === "tsv" ? "\t" : undefined);
      grid(box, rows, more);
    } else if (kind === "sheet") {
      const office = await import("./office");
      workbook(box, ext === "ods" ? office.ods(await source.bytes()) : office.xlsx(await source.bytes()));
    } else if (kind === "docx") {
      const mammoth = (await import("mammoth")).default;
      const bytes = await source.bytes();
      const { value } = await mammoth.convertToHtml({ arrayBuffer: bytes.slice().buffer as ArrayBuffer });
      paper(box, value || '<p class="none">This document is empty.</p>', false);
    } else if (kind === "odt") {
      paper(box, (await import("./office")).odt(await source.bytes()), false);
    } else if (kind === "slides") {
      const deck = (await import("./office")).pptx(await source.bytes());
      box.innerHTML = `<div class="deck" style="--ratio:${deck.ratio}">${deck.slides.map((s, i) => `<figure>${s}<figcaption>${i + 1} of ${deck.slides.length}</figcaption></figure>`).join("")}</div>`;
    } else if (kind === "pdf") await pdf(box, await source.bytes());
    else if (kind === "notebook") notebook(box, await text());
    else if (kind === "markdown") paper(box, render(await text()), true);
    else if (kind === "page" || kind === "react") {
      const source_ = await text();
      const html = kind === "page" ? source_ : await artifact(source_);
      box.innerHTML = '<iframe class="artifact" title="Preview"></iframe>';
      await load(box.querySelector("iframe")!, html);
    } else if (kind === "mermaid") {
      paper(box, render(`\`\`\`mermaid\n${(await text()).replace(/```/g, "")}\n\`\`\``), true);
    } else if (kind === "svg") picture(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(await text())}`);
    else if (kind === "image") picture(await url());
    else if (kind === "audio" || kind === "video") box.innerHTML = `<div class="picture"><${kind} controls src="${await url()}"></${kind}></div>`;
    else if (kind === "font") {
      const family = `hx-${Math.random().toString(36).slice(2)}`;
      document.fonts.add(await new FontFace(family, (await source.bytes()).slice().buffer as ArrayBuffer).load());
      box.innerHTML = `<div class="specimen" style="font-family:${family}">${[48, 32, 22, 16].map((n) => `<p style="font-size:${n}px">Sphinx of black quartz, judge my vow. 0123456789</p>`).join("")}<p style="font-size:22px">ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>abcdefghijklmnopqrstuvwxyz<br>!?&amp;@#%()[]{}«»“”—</p></div>`;
    } else if (kind === "iwork" || kind === "archive") {
      const { unzip, dataUrl } = await import("./office");
      const files = unzip(await source.bytes());
      const preview = kind === "iwork" ? files["preview.jpg"] ?? files["QuickLook/Thumbnail.jpg"] : undefined;
      if (preview) picture(dataUrl(preview, "image/jpeg"));
      else if (kind === "iwork") await quicklook("This file carries no preview.");
      else {
        const names = Object.keys(files).filter((n) => !n.endsWith("/"));
        grid(box, [["File", "Bytes"], ...names.slice(0, 2000).map((n) => [n, files[n].length.toLocaleString("en-US")])], names.length > 2000);
      }
    } else await quicklook("This kind of file can't be shown here.");
  } catch (e) {
    console.error(e);
    await quicklook(String((e as Error)?.message ?? e));
  }
  box.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    if (/^https?:/.test(a.href)) source.browse(a.href);
  }));
}
