// The chat folder's own editor: files on the left, open tabs and the code on the right.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { invoke } from "./api";
import { icon } from "./chips";
import { I } from "./icons";
import { esc, render } from "./md";
import { confirmBox, contexts, Item } from "./menu";
import { shortPath } from "./state";

type Entry = { name: string; dir: boolean };
type Doc = { path: string; saved: string; state: EditorState; preview: boolean };

const HIDDEN = new Set([".git", "node_modules", ".DS_Store"]);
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

export type Ide = { open(path: string): void; refresh(): void; dirty(): boolean; destroy(): void };

export function ide(el: HTMLElement, root: string, terminal: (cwd: string) => void, browse: (url: string) => void): Ide {
  root = root.replace(/[/\\]+$/, "") || "/";
  el.innerHTML = `<aside><input type="search" placeholder="Search files" spellcheck="false"><div class="tree"></div></aside>
    <section><nav class="files"></nav><div class="crumbs"></div><div class="pane"></div></section>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const tree = q(".tree"), search = q<HTMLInputElement>("input"), code = q(".pane");
  const docs: Doc[] = [], opened = new Set<string>(), kids = new Map<string, Entry[]>();
  let active: Doc | null = null, view: EditorView | null = null, every: string[] | null = null;
  const name = (p: string) => p.split("/").pop()!;
  const rel = (p: string) => p.slice(root.length + 1);
  const changed = (d: Doc) => d.state.doc.toString() !== d.saved;

  const list = async (dir: string) => {
    const got = await invoke<Entry[]>("fs_list", { path: dir }).catch(() => [] as Entry[]);
    kids.set(dir, got.filter((e) => !HIDDEN.has(e.name)));
  };

  const row = (path: string, dir: boolean, depth: number, label = name(path)) =>
    `<button class="node${active?.path === path ? " on" : ""}" data-path="${esc(path)}" data-dir="${dir ? 1 : ""}" style="--d:${depth}">
      ${dir ? `<i class="chev${opened.has(path) ? " down" : ""}">${I.chevron}</i>${I.folder}` : `<i class="chev"></i>${icon(path)}`}<span>${esc(label)}</span></button>`;
  const branch = (dir: string, depth: number): string => (kids.get(dir) ?? []).map((e) => {
    const path = `${dir === "/" ? "" : dir}/${e.name}`;
    return row(path, e.dir, depth) + (e.dir && opened.has(path) ? branch(path, depth + 1) : "");
  }).join("");

  const drawTree = () => {
    const text = search.value.trim().toLowerCase();
    if (!text) tree.innerHTML = branch(root, 0) || '<p class="none">Empty folder.</p>';
    else {
      const hits = (every ?? []).filter((f) => f.toLowerCase().includes(text)).slice(0, 200);
      tree.innerHTML = hits.map((f) => row(`${root}/${f}`, false, 0, f)).join("") || `<p class="none">${every ? "No files match." : "Reading…"}</p>`;
    }
    tree.querySelectorAll<HTMLElement>(".node").forEach((n) => contexts.set(n, (): Item[] => [
      { label: "Copy path", run: () => { navigator.clipboard.writeText(n.dataset.path!); } },
      { label: "Open terminal here", run: () => terminal(n.dataset.dir ? n.dataset.path! : n.dataset.path!.replace(/\/[^/]+$/, "")) },
    ]));
  };

  const drawTabs = () => {
    q(".files").innerHTML = docs.map((d, i) => `<div class="file${d === active ? " on" : ""}" data-i="${i}" title="${esc(shortPath(d.path))}">${icon(d.path)}<span>${esc(name(d.path))}</span><button title="Close">${changed(d) ? "<b></b>" : I.close}</button></div>`).join("");
    q(".crumbs").innerHTML = active ? `<span>${rel(active.path).split("/").map(esc).join(`<i>${I.chevron}</i>`)}</span>
      ${/\.(md|markdown)$/i.test(active.path) ? `<button data-preview>${active.preview ? "Code" : "Preview"}</button>` : ""}
      <button data-copy>Copy</button><button class="primary" data-save ${changed(active) ? "" : "disabled"}>Save</button>` : "";
  };

  const language = new Compartment();
  const extensions = () => [
    lineNumbers(), foldGutter(), history(), drawSelection(), indentOnInput(), bracketMatching(), highlightActiveLine(), highlightActiveLineGutter(), highlightSelectionMatches(),
    syntaxHighlighting(colours), language.of([]),
    keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { void write(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (!active) return;
      const was = changed(active);
      active.state = u.state;
      if (u.docChanged && was !== changed(active)) drawTabs();
    }),
  ];

  const show = (d: Doc | null) => {
    active = d;
    view?.destroy();
    view = null;
    code.innerHTML = "";
    if (!d) code.innerHTML = `<div class="hint">${I.folder}<b>${esc(name(root) || root)}</b><span>Choose a file to read or edit it.</span></div>`;
    else if (d.preview) {
      code.innerHTML = `<div class="msg ai doc">${render(d.state.doc.toString())}</div>`;
      code.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); if (/^https?:/.test(a.href)) browse(a.href); }));
    } else {
      view = new EditorView({ state: d.state, parent: code });
      const lang = LanguageDescription.matchFilename(languages, name(d.path));
      lang?.load().then((support) => { if (active === d) view?.dispatch({ effects: language.reconfigure(support) }); });
    }
    drawTabs();
    drawTree();
  };

  const open = async (path: string) => {
    const known = docs.find((d) => d.path === path);
    if (known) return show(known);
    let text: string;
    try { text = await invoke<string>("agent_read", { root, path: rel(path) }); }
    catch (e) { view?.destroy(); view = null; active = null; drawTabs(); code.innerHTML = `<div class="hint">${esc(String(e))}</div>`; return; }
    const doc = { path, saved: "", state: EditorState.create({ doc: text, extensions: extensions() }), preview: false };
    doc.saved = doc.state.doc.toString();
    docs.push(doc);
    show(doc);
  };

  async function write() {
    const d = active;
    if (!d || !changed(d)) return;
    const disk = await invoke<string>("agent_read", { root, path: rel(d.path) }).catch(() => null);
    if (disk !== null && disk.replace(/\r\n?/g, "\n") !== d.saved &&
        !(await confirmBox("Overwrite the newer file?", "It changed on disk since you opened it, perhaps by an assistant.", "Overwrite"))) return;
    const text = d.state.doc.toString();
    try { await invoke("agent_write", { root, path: rel(d.path), content: text }); d.saved = text; }
    catch (e) { code.insertAdjacentHTML("afterbegin", `<p class="none">${esc(String(e))}</p>`); }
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
      if (changed(d)) continue;
      const disk = await invoke<string>("agent_read", { root, path: rel(d.path) }).catch(() => null);
      if (disk === null) continue;
      const next = EditorState.create({ doc: disk, extensions: extensions() });
      if (next.doc.toString() === d.saved) continue;
      d.state = next;
      d.saved = next.doc.toString();
      redraw ||= d === active;
    }
    if (redraw) show(active); else drawTree();
  };

  const names = async () => {
    const git = await invoke<string>("proc_capture", { bin: "git", args: ["-C", root, "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard"] }).catch(() => null);
    every = git !== null ? git.split("\n").filter(Boolean) : await invoke<string[]>("agent_list", { root, path: "" }).catch(() => []);
    if (search.value) drawTree();
  };

  tree.addEventListener("click", async (e) => {
    const n = (e.target as HTMLElement).closest<HTMLElement>(".node");
    if (!n) return;
    const path = n.dataset.path!;
    if (!n.dataset.dir) return void open(path);
    if (opened.delete(path)) return drawTree();
    opened.add(path);
    await list(path);
    drawTree();
  });
  search.addEventListener("input", drawTree);
  q(".files").addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>(".file");
    if (!tab) return;
    const d = docs[+tab.dataset.i!];
    if ((e.target as HTMLElement).closest("button")) void shut(d); else show(d);
  });
  q(".crumbs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b || !active) return;
    if ("save" in b.dataset) void write();
    if ("copy" in b.dataset) { navigator.clipboard.writeText(active.state.doc.toString()); b.textContent = "Copied"; }
    if ("preview" in b.dataset) { active.preview = !active.preview; show(active); }
  });

  show(null);
  void list(root).then(drawTree);
  void names();
  return { open, refresh: () => void refresh(), dirty: () => docs.some(changed), destroy: () => view?.destroy() };
}
