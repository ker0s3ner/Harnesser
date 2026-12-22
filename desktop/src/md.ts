import DOMPurify from "dompurify";
import katex from "katex";
import { marked } from "marked";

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
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))).join("");
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }) as string,
    { FORBID_TAGS: ["style", "form", "iframe"], FORBID_ATTR: ["style"] });
  return html.replace(/@@M(\d+)@@/g, (_, i) => math[+i] ?? "");
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
