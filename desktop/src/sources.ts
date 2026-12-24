// Citations in a reply become small pills with a hover card, and are listed with the reply's pictures
// in the side panel. Icons are letters drawn here: fetching a site's own icon would tell it what you read.
import { invoke } from "./api";
import { esc } from "./md";

export type Source = { url: string; title: string; site: string };

const hue = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
export const badge = (site: string) => `<i class="badge" style="background:hsl(${hue(site)} 55% 42%)">${esc(site[0]?.toUpperCase() ?? "?")}</i>`;

function read(a: HTMLAnchorElement): Source | null {
  if (!/^https?:/i.test(a.getAttribute("href") ?? "")) return null;
  const host = new URL(a.href).hostname.replace(/^www\./, "");
  // the link's words are the writer's sentence, not the page's name
  return { url: a.href, title: stand(new URL(a.href), host), site: host };
}

/** What to show until the page's own title arrives, or if it has none: the end of its address. */
function stand(url: URL, host: string): string {
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  try { return decodeURIComponent(last).replace(/\.(html?|php|aspx?)$/i, "").replace(/[-_]+/g, " ") || host; } catch { return host; }
}

const names = new Map<string, Promise<string>>();
/** Puts the page's own title into each `[data-title]` under `root`. */
export function titles(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("[data-title]").forEach(async (el) => {
    const url = el.dataset.title!;
    if (!names.has(url)) names.set(url, invoke<string>("page_title", { url })
      .then((t) => (t ? new DOMParser().parseFromString(t, "text/html").body.textContent ?? "" : "")).catch(() => ""));
    const name = await names.get(url)!;
    if (name) el.textContent = name;
  });
}

/** A citation stands after its sentence, in brackets or past the full stop. A link whose words the sentence
    needs is left alone, however it is wrapped in bold or italics. */
function cites(a: Element): boolean {
  const block = a.closest("p, li, h1, h2, h3, h4, h5, h6, blockquote, div") ?? a.parentElement!;
  const beside = (after: boolean) => {
    const range = document.createRange();
    range.selectNodeContents(block);
    if (after) range.setStartAfter(a); else range.setEndBefore(a);
    const part = range.cloneContents();
    // a nested list is its own text, and the other citations in a row don't count
    part.querySelectorAll("a, ul, ol").forEach((n) => n.remove());
    return part.textContent ?? "";
  };
  return /^[\s.,;:()[\]|·]*$/.test(beside(true)) && /[.!?…:;([|·—–]["'”’)\]]*[\s,]*$/.test(beside(false));
}

export function cite(msg: HTMLElement): Source[] {
  const found = new Map<string, Source>();
  const cited: [HTMLAnchorElement, Source][] = [];
  msg.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
    const s = read(a);
    if (!s) return;
    found.set(s.url, s);
    if (!a.closest("pre, code, table") && cites(a)) cited.push([a, s]);
  });
  // neighbouring citations share one pill: "Quanta +2"
  let pill: HTMLAnchorElement | null = null, group: Source[] = [];
  const bracketed = new Set<HTMLAnchorElement>();
  for (const [a, s] of cited) {
    const before = a.previousSibling;
    const joins = pill && (before === pill || (before?.nodeType === 3 && /^[\s,;()|·]*$/.test(before.textContent!) && before.previousSibling === pill));
    if (joins) {
      if (before !== pill) before!.remove();
      group.push(s);
      a.remove();
    } else {
      pill = a;
      group = [s];
      a.className = "pill";
      // drop the brackets models like to wrap citations in
      if (before?.nodeType === 3 && /[([]\s*$/.test(before.textContent!)) {
        before.textContent = before.textContent!.replace(/[([]\s*$/, "");
        bracketed.add(a);
      }
    }
    pill!.innerHTML = `${badge(group[0].site)}<span>${esc(group[0].site)}${group.length > 1 ? ` +${group.length - 1}` : ""}</span>`;
    pill!.dataset.cites = JSON.stringify(group);
  }
  // the closing bracket only shows up after the whole group has been merged
  for (const a of bracketed) {
    const after = a.nextSibling;
    if (after?.nodeType === 3) after.textContent = after.textContent!.replace(/^\s*[)\]]/, "");
  }
  return [...found.values()];
}

let card: HTMLElement | null = null, leaving = 0;
const drop = () => { card?.remove(); card = null; };

export function hoverCards(box: HTMLElement, open: (url: string) => void) {
  box.addEventListener("mouseover", (e) => {
    const pill = (e.target as HTMLElement).closest<HTMLElement>(".pill");
    if (!pill) return;
    clearTimeout(leaving);
    drop();
    card = document.createElement("div");
    card.className = "citecard";
    for (const s of JSON.parse(pill.dataset.cites!) as Source[]) {
      const b = document.createElement("button");
      b.innerHTML = `<small>${badge(s.site)}${esc(s.site)}</small><b data-title="${esc(s.url)}">${esc(s.title)}</b>`;
      b.addEventListener("click", () => { drop(); open(s.url); });
      card.appendChild(b);
    }
    card.addEventListener("mouseenter", () => clearTimeout(leaving));
    card.addEventListener("mouseleave", drop);
    document.body.appendChild(card);
    titles(card);
    const r = pill.getBoundingClientRect();
    card.style.left = Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8)) + "px";
    card.style.top = (r.bottom + card.offsetHeight + 6 < innerHeight ? r.bottom + 4 : r.top - card.offsetHeight - 4) + "px";
  });
  box.addEventListener("mouseout", (e) => { if ((e.target as HTMLElement).closest(".pill")) leaving = window.setTimeout(drop, 250); });
  box.addEventListener("scroll", drop);
}
