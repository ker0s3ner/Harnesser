// Office files are zipped XML. These read enough of it to show the content: sheets, pages and slides.
// Everything in them is untrusted, so every string is escaped and every number checked.
import { Unzipped, unzipSync } from "fflate";
import { esc } from "./md";

const ROWS = 2000, COLS = 100, UNPACKED = 80_000_000;

export function unzip(bytes: Uint8Array): Unzipped {
  let total = 0;
  // a small file can unpack to gigabytes
  return unzipSync(bytes, { filter: (f) => (total += f.originalSize) <= UNPACKED });
}
const decoder = new TextDecoder();
const xml = (zip: Unzipped, path: string): Document | null =>
  zip[path] ? new DOMParser().parseFromString(decoder.decode(zip[path]), "application/xml") : null;
// elements are matched by local name: each producer picks its own prefixes
const all = (node: Document | Element | null | undefined, name: string): Element[] => (node ? [...node.getElementsByTagNameNS("*", name)] : []);
const first = (node: Document | Element | null | undefined, name: string) => all(node, name)[0] as Element | undefined;
const kids = (node: Element | undefined, name: string) => (node ? [...node.children].filter((c) => c.localName === name) : []);
const attr = (el: Element | undefined, name: string): string => (el ? [...el.attributes].find((a) => a.name === name || a.localName === name)?.value ?? "" : "");

/** The files a part points to, by relationship id. */
function rels(zip: Unzipped, part: string): Map<string, { target: string; type: string }> {
  const cut = part.lastIndexOf("/"), dir = part.slice(0, cut);
  const found = new Map<string, { target: string; type: string }>();
  for (const r of all(xml(zip, `${dir}/_rels/${part.slice(cut + 1)}.rels`), "Relationship")) {
    const to = attr(r, "Target"), parts = (to.startsWith("/") ? to.slice(1) : `${dir}/${to}`).split("/"), path: string[] = [];
    for (const p of parts) p === ".." ? path.pop() : p && path.push(p);
    found.set(attr(r, "Id"), { target: path.join("/"), type: attr(r, "Type") });
  }
  return found;
}

/* -------------------------------------------------------------- spreadsheets */
export type Sheet = { name: string; rows: string[][]; more: boolean };

const column = (ref: string) => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "A")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** A number as its cell's format would show it, for the formats that change what it means. */
function shown(value: number, format: string, epoch1904: boolean): string {
  if (!Number.isFinite(value)) return "";
  const bare = format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  if (/[ymdhs]/i.test(bare)) {
    const date = new Date(Math.round((value + (epoch1904 ? 1462 : 0) - 25569) * 86_400_000));
    if (!Number.isFinite(date.getTime())) return String(value);
    const iso = date.toISOString();
    if (value < 1) return iso.slice(11, 16);
    return /[hs]/i.test(bare) ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
  }
  const places = /\.(0+)/.exec(bare)?.[1].length;
  if (bare.includes("%")) return `${(value * 100).toFixed(places ?? 0)}%`;
  if (places !== undefined || bare.includes(",")) {
    const text = value.toLocaleString("en-US", { minimumFractionDigits: places ?? 0, maximumFractionDigits: places ?? 0, useGrouping: bare.includes(",") });
    const sign = /[$€£¥]/.exec(format)?.[0];
    return sign ? (/^[^0#]*[$€£¥]/.test(format) ? sign + text : `${text} ${sign}`) : text;
  }
  return String(+value.toPrecision(12));
}

// the date, time and percent formats Excel builds in, which the file doesn't spell out
const BUILT_IN: Record<number, string> = { 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 14: "yyyy-mm-dd", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy",
  18: "h:mm", 19: "h:mm:ss", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm", 45: "mm:ss", 46: "h:mm:ss", 47: "mm:ss" };

export function xlsx(bytes: Uint8Array): Sheet[] {
  const zip = unzip(bytes);
  const book = xml(zip, "xl/workbook.xml");
  if (!book) throw new Error("This is not an Excel workbook, or it is protected with a password.");
  const links = rels(zip, "xl/workbook.xml");
  const epoch1904 = /^(1|true)$/.test(attr(first(book, "workbookPr"), "date1904"));
  // a phonetic guide sits beside the text it annotates and is not part of it
  const text = (el: Element) => all(el, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent).join("");
  const shared = all(xml(zip, "xl/sharedStrings.xml"), "si").map(text);
  const styles = xml(zip, "xl/styles.xml");
  const custom = new Map(all(styles, "numFmt").map((f) => [+attr(f, "numFmtId"), attr(f, "formatCode")]));
  const formats = kids(first(styles, "cellXfs"), "xf").map((x) => custom.get(+attr(x, "numFmtId")) ?? BUILT_IN[+attr(x, "numFmtId")] ?? "");

  return all(book, "sheet").map((sheet) => {
    const data = xml(zip, links.get(attr(sheet, "r:id"))?.target ?? "");
    const rows: string[][] = [];
    let more = false, at = -1;
    for (const row of all(data, "row")) {
      at = attr(row, "r") ? +attr(row, "r") - 1 : at + 1;
      if (at >= ROWS) { more = true; break; }
      const cells: string[] = [];
      let col = -1;
      for (const c of kids(row, "c")) {
        col = attr(c, "r") ? column(attr(c, "r")) : col + 1;
        if (col >= COLS) { more = true; continue; }
        const type = attr(c, "t"), raw = kids(c, "v")[0]?.textContent ?? "", formula = kids(c, "f")[0]?.textContent;
        cells[col] = type === "s" ? shared[+raw] ?? "" : type === "inlineStr" ? text(c) : type === "b" ? (raw === "1" ? "TRUE" : "FALSE")
          : type === "str" || type === "e" || type === "d" ? raw
          // a file written by a script has formulas nobody has worked out yet
          : raw === "" ? (formula ? `=${formula}` : "") : shown(+raw, formats[+attr(c, "s")] ?? "", epoch1904);
      }
      rows[at] = cells;
    }
    return { name: attr(sheet, "name") || "Sheet", rows: Array.from(rows, (r) => r ?? []), more };
  });
}

export function ods(bytes: Uint8Array): Sheet[] {
  const doc = xml(unzip(bytes), "content.xml");
  return all(doc, "table").map((table) => {
    const rows: string[][] = [];
    let more = false, blank = 0;
    for (const row of all(table, "table-row")) {
      const cells: string[] = [];
      let col = 0;
      for (const c of [...row.children]) {
        const times = +attr(c, "number-columns-repeated") || 1, value = kids(c, "p").map((p) => p.textContent).join("\n");
        if (value) for (let i = 0; i < times && col + i < COLS; i++) cells[col + i] = value;
        if (value && col + times > COLS) more = true;
        col += times;
      }
      const times = +attr(row, "number-rows-repeated") || 1;
      if (!cells.length) { blank += times; continue; } // sheets end in a million empty rows
      for (let i = 0; i < blank && rows.length < ROWS; i++) rows.push([]);
      blank = 0;
      for (let i = 0; i < times && rows.length < ROWS; i++) rows.push(cells);
      if (rows.length >= ROWS) { more = true; break; }
    }
    return { name: attr(table, "name") || "Sheet", rows, more };
  });
}

/* ------------------------------------------------------- OpenDocument pages */
/** The text, headings, lists and tables of an .odt or .odp, as plain HTML. */
export function odt(bytes: Uint8Array): string {
  const doc = xml(unzip(bytes), "content.xml");
  const walk = (el: Element, depth: number): string => {
    if (depth > 40) return "";
    const inner = () => [...el.childNodes].map((n) => (n.nodeType === 3 ? esc(n.textContent ?? "") : n.nodeType === 1 ? walk(n as Element, depth + 1) : "")).join("");
    const name = el.localName;
    if (name === "h") { const level = Math.min(6, Math.max(1, +attr(el, "outline-level") || 1)); return `<h${level}>${inner()}</h${level}>`; }
    if (name === "p") return `<p>${inner()}</p>`;
    if (name === "list") return `<ul>${inner()}</ul>`;
    if (name === "list-item") return `<li>${inner()}</li>`;
    if (name === "table") return `<table>${inner()}</table>`;
    if (name === "table-row") return `<tr>${inner()}</tr>`;
    if (name === "table-cell") return `<td>${inner()}</td>`;
    if (name === "page") return `<section>${inner()}</section>`;
    if (name === "s") return " ".repeat(Math.min(80, +attr(el, "c") || 1));
    if (name === "tab") return " ";
    if (name === "line-break") return "<br>";
    return inner();
  };
  const body = first(doc, "body");
  if (!body) throw new Error("This is not an OpenDocument file.");
  return walk(body, 0);
}

/* -------------------------------------------------------------------- slides */
const PICTURE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };

export function dataUrl(bytes: Uint8Array, type: string) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

type Box = { x: number; y: number; w: number; h: number };
function place(shape: Element | undefined): Box | null {
  const xfrm = first(shape, "xfrm"), off = first(xfrm, "off"), ext = first(xfrm, "ext");
  return off && ext ? { x: +attr(off, "x") || 0, y: +attr(off, "y") || 0, w: +attr(ext, "cx") || 0, h: +attr(ext, "cy") || 0 } : null;
}
const placeholder = (shape: Element) => first(shape, "ph");
/** A placeholder with no position of its own takes the one its layout or master gives that slot. */
function inherited(shape: Element, parents: Document[]): Box | null {
  const ph = placeholder(shape);
  if (!ph) return null;
  const idx = attr(ph, "idx"), type = attr(ph, "type").replace("ctrTitle", "title").replace("subTitle", "body") || "body";
  for (const parent of parents) {
    const slots = all(parent, "sp").filter((s) => placeholder(s));
    const match = slots.find((s) => idx && attr(placeholder(s), "idx") === idx) ??
      slots.find((s) => (attr(placeholder(s), "type").replace("ctrTitle", "title").replace("subTitle", "body") || "body") === type);
    const box = place(match);
    if (box) return box;
  }
  return null;
}

/** Each slide as positioned boxes on a canvas of the deck's shape. Theme art and effects are left out. */
export function pptx(bytes: Uint8Array): { ratio: number; slides: string[] } {
  const zip = unzip(bytes);
  const deck = xml(zip, "ppt/presentation.xml");
  if (!deck) throw new Error("This is not a PowerPoint file, or it is protected with a password.");
  const size = first(deck, "sldSz"), width = +attr(size, "cx") || 12_192_000, height = +attr(size, "cy") || 6_858_000;
  const links = rels(zip, "ppt/presentation.xml");
  const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(3)}%`;
  const style = (b: Box) => `left:${pct(b.x, width)};top:${pct(b.y, height)};width:${pct(b.w, width)};height:${pct(b.h, height)}`;
  // sizes follow the slide, so a deck reads the same in a narrow panel: cqw is a hundredth of the slide's width
  const type = (hundredths: number) => `${((hundredths * 127) / width * 100).toFixed(3)}cqw`;

  const slides = all(deck, "sldId").slice(0, 200).map((id) => {
    const path = links.get(attr(id, "r:id"))?.target ?? "";
    const slide = xml(zip, path), own = rels(zip, path);
    const layoutPath = [...own.values()].find((r) => r.type.endsWith("/slideLayout"))?.target ?? "";
    const masterPath = [...rels(zip, layoutPath).values()].find((r) => r.type.endsWith("/slideMaster"))?.target ?? "";
    const parents = [xml(zip, layoutPath), xml(zip, masterPath)].filter(Boolean) as Document[];

    const paragraphs = (body: Element | undefined, base: number) => kids(body, "p").map((p) => {
      const align = { ctr: "center", r: "right", just: "justify" }[attr(kids(p, "pPr")[0], "algn")] ?? "";
      const level = Math.min(8, +attr(kids(p, "pPr")[0], "lvl") || 0);
      const runs = [...p.children].map((r) => {
        if (r.localName === "br") return "<br>";
        const t = kids(r, "t")[0]?.textContent;
        if (!t) return "";
        const props = kids(r, "rPr")[0];
        const colour = attr(first(kids(props, "solidFill")[0], "srgbClr"), "val");
        const css = [`font-size:${type(+attr(props, "sz") || base)}`, attr(props, "b") === "1" ? "font-weight:700" : "",
          attr(props, "i") === "1" ? "font-style:italic" : "", /^[0-9a-f]{6}$/i.test(colour) ? `color:#${colour}` : ""].filter(Boolean).join(";");
        return `<span style="${css}">${esc(t)}</span>`;
      }).join("");
      return `<p style="font-size:${type(base)};${align ? `text-align:${align};` : ""}${level ? `margin-left:${level * 4}cqw` : ""}">${runs || "&nbsp;"}</p>`;
    }).join("");

    const shape = (el: Element, depth: number): string => {
      if (el.localName === "grpSp") return depth < 8 ? [...el.children].map((c) => shape(c, depth + 1)).join("") : "";
      if (el.localName === "sp") {
        const body = first(el, "txBody");
        const fill = attr(first(kids(kids(el, "spPr")[0], "solidFill")[0], "srgbClr"), "val");
        if (!all(body, "t").length && !/^[0-9a-f]{6}$/i.test(fill)) return "";
        const slot = attr(placeholder(el), "type"), title = /title/i.test(slot) && slot !== "subTitle";
        const box = place(el) ?? inherited(el, parents) ?? { x: width * 0.07, y: height * (title ? 0.08 : 0.28), w: width * 0.86, h: height * (title ? 0.16 : 0.6) };
        return `<div class="shape${title ? " title" : ""}" style="${style(box)}${/^[0-9a-f]{6}$/i.test(fill) ? `;background:#${fill}` : ""}">${paragraphs(body, title ? 4000 : 1800)}</div>`;
      }
      if (el.localName === "pic") {
        const target = own.get(attr(first(el, "blip"), "embed"))?.target ?? "";
        const kind = PICTURE[target.split(".").pop()!.toLowerCase()], box = place(el) ?? inherited(el, parents);
        return kind && box && zip[target] ? `<img class="shape" alt="" style="${style(box)}" src="${dataUrl(zip[target], kind)}">` : "";
      }
      if (el.localName === "graphicFrame") {
        const table = first(el, "tbl"), box = place(el);
        if (!box) return "";
        if (!table) return `<div class="shape missing" style="${style(box)}">Chart or diagram</div>`;
        return `<div class="shape" style="${style(box)}"><table>${kids(table, "tr").map((r) => `<tr>${kids(r, "tc").map((c) => `<td>${paragraphs(first(c, "txBody"), 1400)}</td>`).join("")}</tr>`).join("")}</table></div>`;
      }
      return "";
    };
    const background = attr(first(first(first(slide, "bg"), "solidFill"), "srgbClr"), "val");
    const tree = first(slide, "spTree");
    return `<div class="slide"${/^[0-9a-f]{6}$/i.test(background) ? ` style="background:#${background}"` : ""}>${tree ? [...tree.children].map((c) => shape(c, 0)).join("") : ""}</div>`;
  });
  return { ratio: width / height, slides };
}
