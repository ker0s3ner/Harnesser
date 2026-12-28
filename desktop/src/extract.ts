// The text of an attached file, whatever it is wrapped in. It is what gets put in the prompt.
import type { Sheet } from "./office";

/** Throws when there is no text to be had. */
export async function extract(name: string, bytes: Uint8Array): Promise<string> {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "pdf") return pdf(bytes);
  if (ext === "docx" || ext === "dotx") {
    const mammoth = (await import("mammoth")).default;
    return (await mammoth.extractRawText({ arrayBuffer: bytes.slice().buffer as ArrayBuffer })).value;
  }
  if (/^(xlsx|xlsm|xltx|ods)$/.test(ext)) {
    const office = await import("./office");
    return sheets(ext === "ods" ? office.ods(bytes) : office.xlsx(bytes));
  }
  if (/^(pptx|ppsx|potx)$/.test(ext)) return (await import("./office")).pptx(bytes).slides.map((s, i) => `## Slide ${i + 1}\n${plain(s)}`).join("\n\n");
  if (ext === "odt" || ext === "odp") return plain((await import("./office")).odt(bytes));
  if (ext === "zip") return zipped(bytes);
  if (ext === "ipynb") return notebook(decode(bytes));
  return decode(bytes);
}

function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  const text = new TextDecoder().decode(bytes);
  if (text.includes("\0") || text.includes("\uFFFD")) throw new Error("not text");
  return text;
}

async function pdf(bytes: Uint8Array): Promise<string> {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  lib.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
  const task = lib.getDocument({ data: bytes.slice() });
  try {
    const doc = await task.promise, pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, 500); n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      const text = items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("").trim();
      if (text) pages.push(`## Page ${n}\n${text}`);
    }
    return pages.join("\n\n"); // empty for a scan: there are only pictures of words
  } finally { void task.destroy(); }
}

const cell = (v = "") => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const sheets = (all: Sheet[]) => all.map((s) =>
  `## Sheet: ${s.name}\n${s.rows.map((r) => Array.from(r, (v) => cell(v)).join(",")).join("\n")}${s.more ? "\n[more rows or columns left out]" : ""}`).join("\n\n");

/** The readers above give HTML: a line for each block, a tab between table cells. */
function plain(html: string): string {
  const spaced = html.replace(/<\/(td|th)>/g, "\t").replace(/<br>|<\/(p|h\d|li|tr|div)>/g, "$&\n");
  return (new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function notebook(source: string): string {
  const join = (v: unknown) => (Array.isArray(v) ? v.join("") : String(v ?? ""));
  return (JSON.parse(source).cells ?? []).map((c: any) => {
    const out = (c.outputs ?? []).map((o: any) => join(o.text ?? o.data?.["text/plain"])).join("").slice(0, 2000);
    return `## ${c.cell_type}\n${join(c.source)}${out ? `\n--- output ---\n${out}` : ""}`;
  }).join("\n\n");
}

/** The text files inside, with every name listed so the rest are known about. */
async function zipped(bytes: Uint8Array): Promise<string> {
  const files = Object.entries((await import("./office")).unzip(bytes)).filter(([path]) => !path.endsWith("/") && !path.startsWith("__MACOSX/"));
  const read = files.map(([path, data]) => {
    try { return `## ${path}\n${decode(data)}`; } catch { return `## ${path}\n[not a text file]`; }
  });
  return read.join("\n\n");
}
