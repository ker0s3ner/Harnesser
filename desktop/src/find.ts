// Getting around a long chat: find text in it, jump between your own messages, and see pictures large.
import { I } from "./icons";
import { esc } from "./md";

/** Find in chat. Matches are painted with highlights, so the transcript itself is left alone. */
export function finder(log: HTMLElement) {
  const bar = document.createElement("div");
  bar.className = "find";
  bar.hidden = true;
  bar.innerHTML = `<input placeholder="Find in chat" spellcheck="false"><small></small>
    <button class="icon" data-f="-1" title="Previous">${I.down}</button><button class="icon" data-f="1" title="Next">${I.down}</button><button class="icon" data-f="0" title="Close">${I.close}</button>`;
  log.before(bar);
  const input = bar.querySelector("input")!, count = bar.querySelector("small")!;
  const marks = (window as any).CSS?.highlights, Mark = (window as any).Highlight;
  let found: Range[] = [], at = 0;
  const paint = () => {
    marks?.delete("found");
    marks?.delete("found-now");
    if (found.length && Mark) {
      marks.set("found", new Mark(...found));
      marks.set("found-now", new Mark(found[at]));
    }
    count.textContent = input.value ? `${found.length ? at + 1 : 0} of ${found.length}` : "";
  };
  const show = () => {
    paint();
    const node = found[at]?.startContainer.parentElement;
    node?.scrollIntoView({ block: "center" });
  };
  const search = () => {
    const needle = input.value.toLowerCase();
    found = [];
    const walker = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
    while (needle && walker.nextNode() && found.length < 500) {
      const node = walker.currentNode, text = node.textContent!.toLowerCase();
      if (node.parentElement!.closest("button, .katex-mathml, style")) continue;
      for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + needle.length);
        found.push(range);
      }
    }
    at = Math.max(0, found.length - 1); // the newest first
    show();
  };
  const close = () => { bar.hidden = true; input.value = ""; found = []; paint(); };
  const step = (by: number) => { if (found.length) { at = (at + by + found.length) % found.length; show(); } };
  input.addEventListener("input", search);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? 1 : -1); }
    if (e.key === "Escape") { e.stopPropagation(); close(); }
  });
  bar.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-f]");
    if (b) +b.dataset.f! ? step(+b.dataset.f!) : close();
  });
  return { open() { bar.hidden = false; input.focus(); input.select(); if (input.value) search(); } };
}

/** A mark down the left edge for each thing you asked. */
export function minimap(log: HTMLElement, map: HTMLElement) {
  const asked = [...log.querySelectorAll<HTMLElement>(".msg.user")];
  map.hidden = asked.length < 3;
  const key = map.hidden ? "" : asked.map((m) => m.textContent).join("\u0000");
  if (map.dataset.key === key) return;
  map.dataset.key = key;
  map.innerHTML = map.hidden ? "" : asked.map((m, i) => `<button data-i="${i}"><i></i><span>${esc((m.textContent || "Image").slice(0, 80))}</span></button>`).join("");
  map.onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
    const target = b && log.querySelectorAll<HTMLElement>(".msg.user")[+b.dataset.i!];
    if (target) log.scrollTo({ top: log.scrollTop + target.getBoundingClientRect().top - log.getBoundingClientRect().top - 24, behavior: "smooth" });
  };
}

export function lightbox(src: string, alt: string) {
  const box = document.createElement("div");
  box.className = "modal lightbox";
  box.tabIndex = -1;
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  box.append(img);
  box.addEventListener("click", () => box.remove());
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); box.remove(); } });
  document.body.append(box);
  box.focus();
}
