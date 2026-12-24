// Small HTML pages a reply draws inside the chat. They run their own scripts in a frame that can
// reach neither the app nor the network: see widget.rs for the rules the page is served under.
import { invoke } from "./api";
import { I } from "./icons";

const THEME = ["bg", "card", "text", "dim", "faint", "line", "line2", "accent"];
const sized = new WeakMap<Window, (height: number) => void>();
const heights = new Map<string, number>(); // by source, so a redrawn widget keeps its place

addEventListener("message", (e) => {
  const h = (e.data as { harnesserHeight?: unknown } | null)?.harnesserHeight;
  if (typeof h === "number" && h > 0 && e.source) sized.get(e.source as Window)?.(h);
});

/** The reply's page with the app's colours and type, and a note back to us of how tall it is. */
export function page(html: string): string {
  const css = getComputedStyle(document.body);
  const vars = THEME.map((n) => `--${n}:${css.getPropertyValue(`--${n}`).trim()}`).join(";");
  return `<!doctype html><meta charset="utf-8"><style>:root{${vars};color-scheme:${document.body.dataset.theme}}
body{margin:0;padding:12px;background:transparent;color:var(--text);font:14px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif}</style>
${html}
<script>(()=>{const tell=()=>parent.postMessage({harnesserHeight:Math.ceil(document.documentElement.getBoundingClientRect().height)},"*");
new ResizeObserver(tell).observe(document.documentElement);addEventListener("load",tell)})()</script>`;
}

/** Puts a page in a frame. The app serves it; the web demo, which has no app, hands it over directly. */
export async function load(frame: HTMLIFrameElement, html: string) {
  frame.setAttribute("sandbox", "allow-scripts");
  const url = await invoke<string | null>("widget_put", { html: page(html) }).catch(() => null);
  if (url) frame.src = url;
  else frame.srcdoc = page(html);
}

export function widget(html: string, expand: (html: string) => void): HTMLElement {
  const box = document.createElement("div");
  box.className = "widget";
  box.innerHTML = `<button class="icon" title="Open in the side panel">${I.panel}</button><iframe title="Widget from the reply"></iframe>`;
  const frame = box.querySelector("iframe")!;
  frame.style.height = `${heights.get(html) ?? 120}px`;
  box.querySelector("button")!.addEventListener("click", () => expand(html));
  frame.addEventListener("load", () => {
    if (frame.contentWindow) sized.set(frame.contentWindow, (h) => {
      const height = Math.min(900, Math.max(40, h));
      heights.set(html, height);
      frame.style.height = `${height}px`;
    });
  });
  void load(frame, html);
  return box;
}

/** Splits a reply around its finished ```widget fences, so each keeps its own frame while text streams on. */
export function pieces(text: string): { widget: boolean; body: string }[] {
  const out: { widget: boolean; body: string }[] = [];
  // any other fence is matched too, so a widget quoted inside one stays quoted
  const fence = /^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1[ \t]*$/gm;
  let last = 0;
  for (const m of text.matchAll(fence)) {
    if (m[2].trim() !== "widget") continue;
    out.push({ widget: false, body: text.slice(last, m.index) }, { widget: true, body: m[3] });
    last = m.index! + m[0].length;
  }
  out.push({ widget: false, body: text.slice(last) });
  return out;
}
