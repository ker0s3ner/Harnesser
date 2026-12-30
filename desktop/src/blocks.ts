// Dresses up rendered markdown: highlighted code with its tools, tables that copy, callouts, task lists and
// diagrams. The set of tools follows T3 Code's chat renderer (github.com/pingdotgg/t3code, MIT).
import hljs from "highlight.js/lib/common";
import { chart } from "./chart";
import { I } from "./icons";
import { map } from "./map";
import { esc } from "./md";
import { looksLikeArtifact } from "./artifact";
import { menuAt } from "./menu";

export type Actions = { preview(source: string, lang?: string): void; run?(command: string): void };

const copied = (button: HTMLElement) => {
  button.innerHTML = I.check;
  setTimeout(() => (button.innerHTML = I.copy), 1200);
};

const tool = (icon: string, title: string, run: (b: HTMLButtonElement) => void) => {
  const b = document.createElement("button");
  b.className = "icon";
  b.title = title;
  b.innerHTML = icon;
  b.addEventListener("click", () => run(b));
  return b;
};

const WRAP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M4 18h5M15.5 15.5 13 18l2.5 2.5"/></svg>';

/** A one-line-or-more shell block that is safe to hand to a terminal: nothing in it can hide from the reader. */
export const runnable = (lang: string, code: string) =>
  /^(sh|bash|zsh|fish|shell|powershell|pwsh)$/.test(lang) && !!code.trim() && !code.trim().endsWith("\\") && !/(?![\n\t])[\p{Cc}\p{Cf}]/u.test(code);

function codeBlock(pre: HTMLElement, actions: Actions) {
  const code = pre.querySelector("code");
  // "```ts src/app.ts", "```ts:src/app.ts" and title="…" all name the file
  const info = /language-(\S+)/.exec(code?.className ?? "")?.[1] ?? "";
  const lang = info.split(":")[0].toLowerCase();
  const name = pre.dataset.title ?? info.split(":").slice(1).join(":");
  const source = (code ?? pre).textContent ?? "";
  if (code && lang && hljs.getLanguage(lang) && source.length < 60_000) code.innerHTML = hljs.highlight(source, { language: lang }).value;
  const wrap = document.createElement("div");
  wrap.className = "code";
  wrap.innerHTML = `<div class="codebar"><span>${esc(name || lang)}</span></div>`;
  const bar = wrap.firstElementChild!;
  bar.append(tool(WRAP, "Wrap lines", (b) => b.classList.toggle("on", wrap.classList.toggle("wrapped"))));
  if (actions.run && runnable(lang, source)) bar.append(tool(I.play, "Run in terminal", () => actions.run!(source.trim())));
  if (/^(html|svg|csv|tsv|md|markdown)$/.test(lang) || (/^(jsx|tsx)$/.test(lang) && looksLikeArtifact(source))) bar.append(tool(I.eye, "Preview", () => actions.preview(source, lang)));
  bar.append(tool(I.copy, "Copy code", (b) => { navigator.clipboard.writeText(source.replace(/\n$/, "")); copied(b); }));
  pre.replaceWith(wrap);
  wrap.append(pre);
}

const rowsOf = (table: HTMLTableElement) => [...table.rows].map((r) => [...r.cells].map((c) => (c.textContent ?? "").trim()));
export const toMarkdown = (rows: string[][]) =>
  rows.map((r, i) => `| ${r.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |` + (i ? "" : `\n|${r.map(() => " --- |").join("")}`)).join("\n");
/** A cell a spreadsheet would run as a formula is written as text. */
export const toCsv = (rows: string[][]) => rows.map((r) => r.map((c) => {
  const safe = /^[=@\t]|^[+-](?![\d.])/.test(c) ? "'" + c : c;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}).join(",")).join("\n");

function table(el: HTMLTableElement) {
  const box = document.createElement("div");
  box.className = "tablebox";
  // built by hand: from a string, WebKit hands back the last table's wrapper with that table still in it
  const scroll = document.createElement("div");
  scroll.className = "tablescroll";
  box.append(scroll);
  el.replaceWith(box);
  scroll.append(el);
  const put = (text: string) => navigator.clipboard.writeText(text);
  box.append(tool(I.copy, "Copy table", (b) => menuAt(b, [
    { label: "Copy as Markdown", run: () => put(toMarkdown(rowsOf(el))) },
    { label: "Copy as CSV", run: () => put(toCsv(rowsOf(el))) },
  ])));
}

/** GitHub's "> [!NOTE]" boxes. */
function callout(quote: HTMLElement) {
  const first = quote.firstElementChild, text = first?.firstChild;
  const kind = text?.nodeType === 3 ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(text.textContent!) : null;
  if (!kind) return;
  text!.textContent = text!.textContent!.slice(kind[0].length);
  if (!text!.textContent && text!.nextSibling?.nodeName === "BR") text!.nextSibling.remove();
  const title = document.createElement("b");
  title.textContent = kind[1][0].toUpperCase() + kind[1].slice(1).toLowerCase();
  quote.prepend(title);
  quote.className = `admon admon-${kind[1].toLowerCase()}`;
}

const drawn = new Map<string, string>(); // diagrams by theme and source
let serial = 0;

/** Mermaid is large, so it is only fetched when a reply first draws with it. */
async function diagram(pre: HTMLElement, source: string) {
  const theme = document.body.dataset.theme === "dark" ? "dark" : "neutral", key = `${theme}\n${source}`;
  let svg: string = drawn.get(key) ?? "";
  if (!svg) {
    try {
      const mermaid = (await import("mermaid")).default;
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily: "inherit", suppressErrorRendering: true });
      svg = String((await mermaid.render(`diagram${++serial}`, source)).svg);
      drawn.set(key, svg);
    } catch { return; } // not finished, or not a diagram: it stays as code
  }
  const holder = pre.closest(".code");
  if (!holder || holder.previousElementSibling?.classList.contains("diagram")) return;
  const figure = document.createElement("div");
  figure.className = "diagram";
  figure.innerHTML = svg;
  holder.before(figure);
  const source_ = holder as HTMLElement;
  source_.hidden = true;
  figure.append(tool(I.code, "Show source", () => (source_.hidden = !source_.hidden)));
}

export function decorate(box: HTMLElement, actions: Actions) {
  box.querySelectorAll("pre > code.language-chart").forEach((code) => {
    const graph = chart(code.textContent ?? "");
    if (graph) code.parentElement!.replaceWith(graph);
  });
  box.querySelectorAll("pre > code.language-map").forEach((code) => {
    const places = map(code.textContent ?? "");
    if (places) code.parentElement!.replaceWith(places);
  });
  box.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
    if (!img.dataset.src) return void img.addEventListener("error", () => img.remove()); // models sometimes invent addresses
    const b = document.createElement("button");
    b.className = "held";
    b.dataset.src = img.dataset.src;
    b.dataset.alt = img.alt;
    b.textContent = `Show picture from ${new URL(img.dataset.src).hostname}`;
    img.replaceWith(b);
  });
  box.querySelectorAll("blockquote").forEach(callout);
  box.querySelectorAll<HTMLInputElement>("li input[type=checkbox]").forEach((c) => c.closest("li")!.classList.add("check-item"));
  box.querySelectorAll("table").forEach((t) => { if (!t.closest(".chart")) table(t); });
  box.querySelectorAll<HTMLElement>("pre:not(.out)").forEach((pre) => {
    const source = pre.querySelector("code.language-mermaid")?.textContent;
    codeBlock(pre, actions);
    if (source) void diagram(pre, source);
  });
  // a picture that opens a list item stands in for the bullet
  box.querySelectorAll("li").forEach((li) => {
    const first = li.querySelector(":scope > img:first-child, :scope > p:first-child > img:first-child");
    if (first && !first.previousSibling?.textContent?.trim()) li.classList.add("pictured");
  });
}
