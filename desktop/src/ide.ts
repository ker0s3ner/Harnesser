// The chat folder's own editor, laid out like Lovable's: a plain file tree on the left, tabs named by path and the code on the right.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { invoke } from "./api";
import { I } from "./icons";
import { live } from "./live";
import { esc, render } from "./md";
import { confirmBox, contexts, Item, menuAt } from "./menu";
import { shortPath, ui } from "./state";
import { looksLikeArtifact } from "./artifact";
import { isText, kindOf, Source, view as viewFile } from "./viewer";

type Entry = { name: string; dir: boolean };
type Doc = { path: string; kind: "text" | "image" | "view"; saved: string; state: EditorState; preview: boolean };

const HIDDEN = new Set([".git", "node_modules", ".DS_Store"]);
const PICTURES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", avif: "image/avif", bmp: "image/bmp" };
const ext = (p: string) => p.slice(p.lastIndexOf(".") + 1).toLowerCase();

const colours = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--c-key)" },
  { tag: [t.string, t.regexp, t.special(t.string)], color: "var(--c-str)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--c-num)" },
  { tag: [t.comment, t.meta], color: "var(--faint)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "var(--c-fn)" },
  { tag: [t.typeName, t.className, t.tagName, t.namespace], color: "var(--c-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--c-prop)" },
  { tag: t.heading, fontWeight: "600" }, { tag: t.link, textDecoration: "underline" },
]);

// quiet, one-colour file icons
const draw = (d: string) => `<svg class="fi" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const word = (w: string, boxed = false) => `<svg class="fi" viewBox="0 0 16 16" fill="currentColor">${boxed ? '<rect x="1" y="1" width="14" height="14" rx="3" opacity=".22"/>' : ""}<text x="8" y="11" text-anchor="middle" font-size="${w.length > 2 ? 7 : 8}" font-weight="700" font-family="ui-sans-serif, system-ui">${w}</text></svg>`;
const FILE = draw('<path d="M4 2h5.500L13 5.500V14H4z"/><path d="M9.500 2v3.500H13"/>');
const BRACES = draw('<path d="M6 2.500c-1.600 0-2 .7-2 2v1.800c0 1-.6 1.700-1.700 1.700C3.400 8 4 8.700 4 9.700v1.800c0 1.300.4 2 2 2M10 2.500c1.600 0 2 .7 2 2v1.800c0 1 .6 1.700 1.700 1.700-1.100 0-1.700.7-1.700 1.700v1.800c0 1.300-.4 2-2 2"/>');
const IMAGE = draw('<rect x="2" y="3" width="12" height="10" rx="1.500"/><circle cx="6" cy="6.500" r="1"/><path d="m3 12 3.500-3.500 2.500 2 2-1.800 2 1.800"/>');
const GIT = draw('<path d="M8 1.500 14.500 8 8 14.500 1.500 8z"/><circle cx="8" cy="8" r="1.200" fill="currentColor"/>');
const STAR = draw('<path d="M8 2v12M2 8h12M3.800 3.800l8.400 8.400M12.200 3.800l-8.400 8.400"/>');
const BOLT = draw('<path d="M9 1.500 3.500 9H8l-1 5.500L12.500 7H8z" fill="currentColor"/>');
const LOCK = draw('<rect x="3" y="7" width="10" height="7" rx="1.500"/><path d="M5.500 7V5a2.500 2.500 0 0 1 5 0v2"/>');
const fileIcon = (name: string) => {
  const n = name.toLowerCase(), e = ext(n);
  if (n.startsWith(".git")) return GIT;
  if (n === "claude.md" || n === "agents.md") return STAR;
  if (n.startsWith("vite.config")) return BOLT;
  if (/\.lock$|-lock\./.test(n)) return LOCK;
  if (e in PICTURES || e === "svg") return IMAGE;
  if (e === "json" || e === "jsonc") return BRACES;
  if (e === "ts" || e === "tsx") return word("TS", true);
  if (e === "js" || e === "jsx" || e === "mjs") return word("JS", true);
  if (e === "md" || e === "markdown") return word("M↓");
  return FILE;
};
const FOLD = draw('<path d="m5 6 3-3 3 3M5 10l3 3 3-3"/>');
const ASK = draw('<path d="M13.500 8.500V12a1 1 0 0 1-1 1H6l-3 2v-2a1 1 0 0 1-.5-1V4a1 1 0 0 1 1-1H9M12 1.500v5M9.500 4h5"/>');
const DOWN = draw('<circle cx="8" cy="8" r="6.200"/><path d="M8 5v5.500M5.800 8.500 8 10.700l2.200-2.200"/>');

export type Ide = { open(path: string): void; refresh(): void; dirty(): boolean; destroy(): void };

export function ide(el: HTMLElement, root: string, terminal: (cwd: string) => void, browse: (url: string) => void): Ide {
  root = root.replace(/[/\\]+$/, "") || "/";
  el.innerHTML = `<aside><div class="seek"><input type="search" placeholder="Search code" spellcheck="false"><button class="fold" title="Close all folders">${FOLD}</button></div><div class="tree"></div></aside>
    <section><nav><div class="files"></div><div class="acts"></div></nav><div class="pane"></div><footer hidden></footer></section>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const tree = q(".tree"), search = q<HTMLInputElement>("input"), pane = q(".pane"), foot = q("footer");
  const docs: Doc[] = [], opened = new Set<string>(), kids = new Map<string, Entry[]>();
  let active: Doc | null = null, view: EditorView | null = null, every: string[] | null = null;
  const name = (p: string) => p.split("/").pop()!;
  const rel = (p: string) => p.slice(root.length + 1);
  const join = (dir: string, child: string) => `${dir === "/" ? "" : dir}/${child}`;
  const changed = (d: Doc) => d.kind === "text" && d.state.doc.toString() !== d.saved;
  /** Source that can also be shown drawn. */
  const drawable = (d: Doc) => d.kind === "text" && isText(kindOf(d.path)) && (kindOf(d.path) !== "react" || looksLikeArtifact(d.state.doc.toString()));
  const base64 = (path: string) => invoke<string>("agent_bytes", { root, path: rel(path) });
  const source = (d: Doc): Source => ({
    name: name(d.path), browse,
    bytes: async () => Uint8Array.from(atob(await base64(d.path)), (c) => c.charCodeAt(0)),
    text: d.kind === "text" ? d.state.doc.toString() : undefined,
    thumbnail: () => invoke<string>("agent_thumbnail", { root, path: rel(d.path) }),
  });
  const drawn = (d: Doc) => { const box = pane.appendChild(document.createElement("div")); void viewFile(box, source(d)); };

  const read = async (dir: string) => {
    const got = await invoke<Entry[]>("fs_list", { path: dir }).catch(() => [] as Entry[]);
    kids.set(dir, got.filter((e) => !HIDDEN.has(e.name)));
  };
  /** A folder and the ones just inside it, so chains of single folders can be shown as one row. */
  const list = async (dir: string) => {
    await read(dir);
    let inner = (kids.get(dir) ?? []).filter((e) => e.dir).slice(0, 60).map((e) => join(dir, e.name));
    for (let depth = 0; depth < 4 && inner.length; depth++) {
      await Promise.all(inner.map(read));
      inner = inner.flatMap((p) => { const only = kids.get(p)!; return only.length === 1 && only[0].dir ? [join(p, only[0].name)] : []; });
    }
  };

  const row = (path: string, dir: boolean, label: string) =>
    `<button class="node${active?.path === path ? " on" : ""}" data-path="${esc(path)}" data-dir="${dir ? 1 : ""}">
      ${dir ? `<i class="chev${opened.has(path) ? " down" : ""}">${I.chevron}</i>` : fileIcon(name(path))}<span>${label}</span><i class="dots">${I.more}</i></button>`;
  const branch = (dir: string): string => (kids.get(dir) ?? []).map((e) => {
    let path = join(dir, e.name), label = esc(e.name);
    if (!e.dir) return row(path, false, label);
    for (let only = kids.get(path); only?.length === 1 && only[0].dir; only = kids.get(path)) {
      path = join(path, only[0].name);
      label += `<s>/</s>${esc(only[0].name)}`;
    }
    return row(path, true, label) + (opened.has(path) ? `<div class="kids">${branch(path)}</div>` : "");
  }).join("");

  /** Puts the file's path where you are typing. */
  const refer = (path: string) => ui.reference(path);
  const menu = (path: string, dir: boolean): Item[] => [
    { label: name(path), disabled: true },
    ...(dir ? [] : [{ label: "Open", run: () => { void open(path); } }]),
    { label: "Reference in chat", run: () => refer(path) },
    "-",
    { label: "Copy path", run: () => { navigator.clipboard.writeText(path); } },
    { label: "Open terminal here", run: () => terminal(dir ? path : path.replace(/\/[^/]+$/, "")) },
  ];

  const drawTree = () => {
    const text = search.value.trim().toLowerCase();
    if (!text) tree.innerHTML = branch(root) || '<p class="none">Empty folder.</p>';
    else {
      const hits = (every ?? []).filter((f) => f.toLowerCase().includes(text)).slice(0, 200);
      tree.innerHTML = hits.map((f) => row(join(root, f), false, esc(f))).join("") || `<p class="none">${every ? "No files match." : "Reading…"}</p>`;
    }
    tree.querySelectorAll<HTMLElement>(".node").forEach((n) => contexts.set(n, () => menu(n.dataset.path!, !!n.dataset.dir)));
  };

  const drawTabs = () => {
    q(".files").innerHTML = docs.map((d, i) => `<div class="file${d === active ? " on" : ""}" data-i="${i}" title="${esc(shortPath(d.path))}"><span>${esc(rel(d.path))}</span><button title="Close">${changed(d) ? "<b></b>" : I.close}</button></div>`).join("");
    const d = active;
    q(".acts").innerHTML = !d ? "" : `${changed(d) ? '<button class="save" data-do="save" title="Save (⌘S)">Save</button>' : ""}
      ${drawable(d) ? `<button data-do="preview">${d.preview ? "Code" : "Preview"}</button>` : ""}
      ${d.kind === "view" ? '<button data-do="open" title="Open in the app this computer uses for it">Open</button><button data-do="reveal" title="Show in its folder">Reveal</button>' : ""}
      <button data-do="ask" title="Reference in chat">${ASK}</button><button data-do="copy" title="Copy the text" ${d.kind === "text" ? "" : "disabled"}>${I.copy}</button>
      <button data-do="download" title="Save a copy in Downloads">${DOWN}<span>Download</span></button>`;
    q(".files .on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const language = new Compartment();
  const extensions = (path: string) => [
    // a README reads as a page and is still typed into; other files keep their line numbers
    kindOf(path) === "markdown" ? live(browse) : lineNumbers(), history(), drawSelection(), indentOnInput(), bracketMatching(), highlightSelectionMatches(), EditorView.lineWrapping,
    syntaxHighlighting(colours), language.of([]),
    keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { void write(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (!active) return;
      const was = changed(active);
      active.state = u.state;
      if (u.docChanged && was !== changed(active)) drawTabs();
    }),
  ];

  const hint = (html: string) => (pane.innerHTML = `<div class="hint">${html}</div>`);

  const show = (d: Doc | null) => {
    active = d;
    view?.destroy();
    view = null;
    pane.innerHTML = "";
    foot.hidden = true;
    if (!d) hint(`<b>${esc(name(root) || root)}</b><span>Choose a file to read or edit it.</span>`);
    else if (d.kind === "view") drawn(d);
    else if (d.kind === "image") {
      pane.innerHTML = '<div class="picture"><img alt=""></div>';
      const img = pane.querySelector("img")!;
      img.alt = name(d.path);
      img.onload = () => { if (active === d) { foot.textContent = `${img.naturalWidth} × ${img.naturalHeight}px`; foot.hidden = false; } };
      base64(d.path).then((data) => { if (active === d) img.src = `data:${PICTURES[ext(d.path)]};base64,${data}`; })
        .catch((e) => { if (active === d) hint(esc(String(e))); });
    } else if (d.preview) {
      drawn(d);
    } else {
      view = new EditorView({ state: d.state, parent: pane });
      const lang = LanguageDescription.matchFilename(languages, /\.lock$/.test(d.path) ? "lock.json" : name(d.path));
      lang?.load().then((support) => { if (active === d) view?.dispatch({ effects: language.reconfigure(support) }); });
    }
    drawTabs();
    drawTree();
  };

  const open = async (path: string) => {
    const known = docs.find((d) => d.path === path);
    if (known) return show(known);
    const kind = kindOf(path);
    const doc: Doc = { path, kind: ext(path) in PICTURES ? "image" : kind !== "other" && !isText(kind) ? "view" : "text", saved: "", state: EditorState.create(), preview: false };
    if (doc.kind === "text") {
      try {
        doc.state = EditorState.create({ doc: await invoke<string>("agent_read", { root, path: rel(path) }), extensions: extensions(path) });
        doc.saved = doc.state.doc.toString();
      } catch (e) {
        if (!/not a text file|too large/.test(String(e))) { view?.destroy(); view = null; active = null; foot.hidden = true; drawTabs(); hint(esc(String(e))); return; }
        doc.kind = "view";
      }
    }
    if (docs.some((d) => d.path === path)) return; // clicked twice while it was being read
    docs.push(doc);
    show(doc);
    if (doc.kind === "view") void base64(path).then((b) => (doc.saved = b)).catch(() => {});
  };

  const failed = (e: unknown) => pane.insertAdjacentHTML("afterbegin", `<p class="none">${esc(String(e))}</p>`);

  async function write() {
    const d = active;
    if (!d || !changed(d)) return;
    const disk = await invoke<string>("agent_read", { root, path: rel(d.path) }).catch(() => null);
    if (disk !== null && disk.replace(/\r\n?/g, "\n") !== d.saved &&
        !(await confirmBox("Overwrite the newer file?", "It changed on disk since you opened it, perhaps by an assistant.", "Overwrite"))) return;
    const text = d.state.doc.toString();
    try { await invoke("agent_write", { root, path: rel(d.path), content: text }); d.saved = text; }
    catch (e) { failed(e); }
    drawTabs();
  }

  const shut = async (d: Doc) => {
    if (changed(d) && !(await confirmBox(`Discard changes to ${name(d.path)}?`, "They have not been saved.", "Discard"))) return;
    const i = docs.indexOf(d);
    docs.splice(i, 1);
    if (d === active) show(docs[Math.max(0, i - 1)] ?? null); else drawTabs();
  };

  /** Picks up what changed on disk: new files, and open ones you haven't touched. */
  const refresh = async () => {
    await Promise.all([root, ...opened].map(list));
    every = null;
    void names();
    let redraw = false;
    for (const d of docs) {
      if (d.kind === "view" && d === active) {
        // drawn again only when the file really changed, so you keep your place in it
        const now = await base64(d.path).catch(() => "");
        redraw ||= !!d.saved && !!now && now !== d.saved;
        d.saved = now;
      }
      if (d.kind !== "text" || changed(d)) continue;
      const disk = await invoke<string>("agent_read", { root, path: rel(d.path) }).catch(() => null);
      if (disk === null) continue;
      const next = EditorState.create({ doc: disk, extensions: extensions(d.path) });
      if (next.doc.toString() === d.saved) continue;
      d.state = next;
      d.saved = next.doc.toString();
      redraw ||= d === active;
    }
    if (redraw) show(active); else drawTree();
  };

  const names = async () => {
    const git = await invoke<string>("proc_capture", { bin: "git", args: ["-C", root, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "ls-files", "--cached", "--others", "--exclude-standard"] }).catch(() => null);
    every = git !== null ? git.split("\n").filter(Boolean) : await invoke<string[]>("agent_list", { root, path: "" }).catch(() => []);
    if (search.value) drawTree();
  };

  tree.addEventListener("click", async (e) => {
    const n = (e.target as HTMLElement).closest<HTMLElement>(".node");
    if (!n) return;
    const path = n.dataset.path!, dots = (e.target as HTMLElement).closest(".dots");
    if (dots) { e.stopPropagation(); return menuAt(dots, menu(path, !!n.dataset.dir)); }
    if (!n.dataset.dir) return void open(path);
    if (opened.delete(path)) return drawTree();
    opened.add(path);
    await list(path);
    drawTree();
  });
  search.addEventListener("input", drawTree);
  q(".fold").addEventListener("click", () => { opened.clear(); drawTree(); });
  q(".files").addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>(".file");
    if (!tab) return;
    const d = docs[+tab.dataset.i!];
    if ((e.target as HTMLElement).closest("button")) void shut(d); else show(d);
  });
  q(".acts").addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b || !active) return;
    const what = b.dataset.do;
    if (what === "save") void write();
    if (what === "preview") { active.preview = !active.preview; show(active); }
    if (what === "ask") refer(active.path);
    if (what === "open" || what === "reveal") invoke("agent_open", { root, path: rel(active.path), reveal: what === "reveal" }).catch(failed);
    if (what === "copy") { navigator.clipboard.writeText(active.state.doc.toString()); b.innerHTML = "Copied"; setTimeout(drawTabs, 1200); }
    if (what === "download") {
      try { const to = await invoke<string>("agent_export", { root, path: rel(active.path) }); foot.textContent = `Saved to ${shortPath(to)}`; foot.hidden = false; }
      catch (err) { failed(err); }
    }
  });

  show(null);
  void list(root).then(drawTree);
  void names();
  return { open, refresh: () => void refresh(), dirty: () => docs.some(changed), destroy: () => view?.destroy() };
}
