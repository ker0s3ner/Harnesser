import DOMPurify from "dompurify";
import katex from "katex";
import { marked } from "marked";

// Showing a picture means asking its server for it, and a model can be talked into putting your data
// in that address. Only Wikimedia's file store loads by itself; anything else waits for a click.
const OWN = /^(data:image\/|blob:|https:\/\/upload\.wikimedia\.org\/)/i;
DOMPurify.addHook("afterSanitizeAttributes", (el) => {
  const src = el.getAttribute("src");
  for (const name of ["src", "srcset", "poster", "background", "xlink:href"]) el.removeAttribute(name);
  if (el.nodeName !== "IMG" || !src) return;
  if (OWN.test(src)) el.setAttribute("src", src);
  else if (/^https:\/\//i.test(src)) el.setAttribute("data-src", src);
});

// a fence may name its file after the language: ```ts src/app.ts
marked.use({ renderer: { code({ text, lang }) {
  const [language = "", ...rest] = (lang ?? "").trim().split(/\s+/);
  const title = rest.join(" ").replace(/^title=/, "").replace(/^["']|["']$/g, "");
  return `<pre${title ? ` data-title="${esc(title)}"` : ""}><code${language ? ` class="language-${esc(language)}"` : ""}>${esc(text)}\n</code></pre>`;
} } });

/** Markdown + LaTeX -> sanitized HTML. Model output is untrusted, so everything goes through DOMPurify. */
export function render(src: string): string {
  const math: string[] = [];
  const stash = (tex: string, display: boolean) => {
    math.push(katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false }));
    return `@@M${math.length - 1}@@`;
  };
  // leave code alone, then pull the maths out before markdown mangles it
  const parts = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/);
  const text = parts.map((p, i) => i % 2 ? p : p
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
    // $x$: no space inside the signs and no letter or digit after, so prices and $VARIABLES stay text
    .replace(/\$([^$\s\\]|[^$\s][^$\n]*?[^$\s\\])\$(?![\w$])/g, (_, t) => stash(t, false))).join("");
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }) as string,
    { FORBID_TAGS: ["style", "form", "iframe", "video", "audio", "source", "picture", "svg"], FORBID_ATTR: ["style"] });
  return html.replace(/@@M(\d+)@@/g, (_, i) => math[+i] ?? "");
}

const split = new Map<string, string[]>();
/** A reply cut into top-level blocks, so that while it streams only the growing one is drawn again. */
export function blocks(src: string): string[] {
  const known = split.get(src);
  if (known) return known;
  const tokens = marked.lexer(src);
  const out: string[] = [];
  let held = "";
  // a link defined in one block and used in another only works if they are drawn together
  if (tokens.some((t) => t.type === "def")) out.push(src);
  else for (const t of tokens) {
    held += t.raw;
    // a formula with a blank or "=" line in it must not be cut in two
    const prose = held.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, "");
    if ((prose.split("$$").length - 1) % 2 || prose.split("\\[").length > prose.split("\\]").length) continue;
    if (held.trim()) out.push(held);
    held = "";
  }
  if (held.trim()) out.push(held);
  if (split.size > 800) split.clear();
  split.set(src, out);
  return out;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
