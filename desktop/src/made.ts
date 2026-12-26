// Under a reply: the documents it made, ready to look at, and the Claude documents it links to.
import { invoke } from "./api";
import { icon } from "./chips";
import { I } from "./icons";
import { esc } from "./md";
import { env } from "./state";
import { extension, kindOf, LABELS } from "./viewer";

// source files have the changes card; these are the things one makes to be looked at
const SHOWN = /^(xlsx|xlsm|ods|csv|tsv|docx|odt|pptx|odp|pdf|ipynb|md|html|svg|png|jpg|jpeg|gif|webp|mp3|wav|mp4|mov|jsx|tsx|pages|numbers|key|doc|xls|ppt|rtf)$/;
const COMPONENT = /^(jsx|tsx)$/;

const full = (path: string, cwd: string) => (/^(\/|[A-Za-z]:)/.test(path) ? path : path.startsWith("~/") ? env.home + path.slice(1) : `${cwd.replace(/\/$/, "")}/${path}`);

/** The files a reply wrote with its tools, and the ones it named afterwards. */
export function candidates(steps: string[], said: string, cwd: string): string[] {
  const found = new Set<string>();
  for (const step of steps) {
    const path = /^(?:write|write_file|create_file|create): (.+)$/i.exec(step)?.[1];
    // a component being written in a project is source, not a thing to show off
    if (path && SHOWN.test(extension(path)) && !COMPONENT.test(extension(path))) found.add(full(path, cwd));
  }
  // a file made by a script only shows up by name, so names in backticks count when the file is there
  for (const [, path] of said.matchAll(/`([^`\n]{1,300}\.[A-Za-z0-9]{2,5})`/g))
    if (SHOWN.test(extension(path)) && !/^(md|jsx|tsx|svg|png)$/.test(extension(path)) && !/[*?<>|]|:\/\//.test(path)) found.add(full(path, cwd));
  return [...found].slice(0, 8);
}

export function madeCard(steps: string[], said: string, cwd: string, open: (path: string) => void): HTMLElement {
  const box = document.createElement("div");
  box.className = "made";
  for (const path of candidates(steps, said, cwd)) {
    const cut = path.lastIndexOf("/"), name = path.slice(cut + 1);
    const b = document.createElement("button");
    b.hidden = true;
    b.innerHTML = `${icon(name)}<span><b>${esc(name)}</b><small>${LABELS[kindOf(name)] ?? "File"}</small></span>${I.panel}`;
    b.addEventListener("click", () => open(path));
    box.append(b);
    // only what is really there
    void invoke<{ name: string; dir: boolean }[]>("fs_list", { path: path.slice(0, cut) || "/" })
      .then((list) => { if (list.some((e) => !e.dir && e.name === name)) b.hidden = false; else b.remove(); }).catch(() => b.remove());
  }
  return box;
}

const DOC = /^https:\/\/claude\.ai\/(?:code\/)?(?:artifact|public\/artifacts)\/([\w-]+)/;

/** A link to a Claude document or artifact becomes a card. It opens in the built-in browser, where you are signed in. */
export function documentCards(box: HTMLElement) {
  box.querySelectorAll<HTMLAnchorElement>("a[href^='https://claude.ai/']").forEach((a) => {
    if (!DOC.test(a.href) || a.closest("table, li")) return;
    const card = document.createElement("span");
    card.className = "made";
    const said = a.textContent?.trim() ?? "";
    const title = said && !said.startsWith("http") ? said : "Claude document";
    card.innerHTML = `<button type="button">${I.file}<span><b>${esc(title)}</b><small>claude.ai</small></span>${I.panel}</button>`;
    // still a link, so the chat's own handling opens it
    a.replaceChildren(card);
  });
}
