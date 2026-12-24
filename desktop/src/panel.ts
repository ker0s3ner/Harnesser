// The right-hand side panel: tabs for Simulator, changes, browser, files, terminal, side chat, tasks, preview.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke, offPty, onNav, onPty, uid } from "./api";
import { servers } from "./agent";
import { ChatView, git, running } from "./chat";
import { load } from "./widget";
import { I } from "./icons";
import { badge, Source, titles } from "./sources";
import { diffRows, FileChange, parsePatch } from "./diff";
import { icon } from "./chips";
import { Ide, ide } from "./ide";
import { esc, render } from "./md";
import { confirmBox, contexts, Item, menuAt } from "./menu";
import { Chat, env, newChat, shortPath, state, ui } from "./state";

export type Kind = "sim" | "changes" | "browser" | "files" | "terminal" | "chat" | "tasks" | "preview" | "sources";
type Tab = { id: string; kind: Kind; title: string; el: HTMLElement; close(): void; sync?(): void; focus?(): void };

export const KINDS: { kind: Kind; label: string; icon: string; key?: string }[] = [
  { kind: "sim", label: "iOS Simulator", icon: I.phone },
  { kind: "changes", label: "Changes", icon: I.changes, key: "changes" },
  { kind: "browser", label: "Browser", icon: I.globe, key: "browser" },
  { kind: "files", label: "Code", icon: I.folder, key: "files" },
  { kind: "terminal", label: "Terminal", icon: I.terminal, key: "terminal" },
  { kind: "chat", label: "Side chat", icon: I.side, key: "sidechat" },
  { kind: "tasks", label: "Background tasks", icon: I.tasks },
];

export const panel = { open: false, tabs: [] as Tab[], active: null as Tab | null };
/** The chat in the main column, which new tabs take their folder from. */
export let current: () => Chat;
export let shortcutFor: (action: string) => string = () => "";
export function setup(chat: () => Chat, shortcut: (a: string) => string) { current = chat; shortcutFor = shortcut; }

const root = () => document.getElementById("panel")!;
const kinds = () => KINDS.filter((k) => k.kind !== "sim" || env.bins.includes("simctl"));

export function toggle(open = !panel.open) {
  panel.open = open;
  document.body.classList.toggle("panel-open", open);
  draw();
}

export function draw() {
  const el = root();
  if (!el.firstElementChild) {
    el.innerHTML = `<div class="resize"></div><header data-tauri-drag-region><div class="tabs"></div><button class="icon add" title="New tab">${I.plus}</button></header>
      <div class="views"></div><div class="launcher"></div>`;
    el.querySelector(".add")!.addEventListener("click", (e) => menuAt(e.currentTarget as Element,
      kinds().map((k) => ({ label: k.label, hint: k.key ? shortcutFor(k.key) : "", run: () => open(k.kind) }))));
    el.querySelector(".resize")!.addEventListener("mousedown", (e) => drag(e as MouseEvent));
  }
  el.querySelector(".tabs")!.innerHTML = panel.tabs.map((t) => `<div class="tab ${t === panel.active ? "on" : ""}" data-id="${t.id}">
    ${KINDS.find((k) => k.kind === t.kind)?.icon ?? (t.kind === "sources" ? I.globe : I.eye)}<span>${esc(t.title)}</span><button title="Close">${I.close}</button></div>`).join("");
  el.querySelectorAll<HTMLElement>(".tab").forEach((tabEl) => {
    const tab = panel.tabs.find((t) => t.id === tabEl.dataset.id)!;
    tabEl.addEventListener("click", (e) => ((e.target as HTMLElement).closest("button") ? askClose(tab) : select(tab)));
    contexts.set(tabEl, () => [
      { label: "Close", run: () => askClose(tab) },
      { label: "Close others", disabled: panel.tabs.length < 2, run: () => [...panel.tabs].forEach((t) => t !== tab && close(t)) },
    ]);
  });
  for (const t of panel.tabs) t.el.hidden = t !== panel.active;
  const launcher = el.querySelector<HTMLElement>(".launcher")!;
  launcher.hidden = !!panel.active;
  launcher.innerHTML = kinds().map((k) => `<button data-k="${k.kind}">${k.icon}<span>${k.label}</span><kbd>${k.key ? esc(shortcutFor(k.key)) : ""}</kbd></button>`).join("");
  launcher.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.addEventListener("click", () => open(b.dataset.k as Kind)));
  sync();
}

export function sync() { for (const t of panel.tabs) t.sync?.(); }

function select(tab: Tab) { panel.active = tab; draw(); tab.focus?.(); }

async function askClose(tab: Tab) {
  if (ides.get(tab)?.dirty() && !(await confirmBox("Close the editor?", "Some files have changes that are not saved.", "Discard them"))) return;
  if (tab.kind !== "terminal" || !state.settings.confirmTerminal || (await confirmBox("Close this terminal?", "Anything still running in it is stopped.", "Close"))) close(tab);
}

export function close(tab: Tab) {
  const i = panel.tabs.indexOf(tab);
  if (i < 0) return;
  tab.close();
  tab.el.remove();
  panel.tabs.splice(i, 1);
  if (panel.active === tab) panel.active = panel.tabs[Math.max(0, i - 1)] ?? null;
  draw();
}

function drag(start: MouseEvent) {
  start.preventDefault();
  const width = root().offsetWidth;
  document.body.classList.add("dragging");
  const move = (e: MouseEvent) => {
    const w = Math.max(320, Math.min(innerWidth - 620, width + start.clientX - e.clientX));
    document.documentElement.style.setProperty("--panel", w + "px");
    sync();
  };
  const up = () => { document.body.classList.remove("dragging"); removeEventListener("mousemove", move); removeEventListener("mouseup", up); sync(); };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}

function add(kind: Kind, title: string): Tab {
  if (!panel.open) toggle(true);
  const el = document.createElement("div");
  el.className = "view-" + kind + " tabview";
  root().querySelector(".views")!.appendChild(el);
  const tab: Tab = { id: uid(), kind, title, el, close: () => {} };
  panel.tabs.push(tab);
  panel.active = tab;
  draw();
  return tab;
}

/** Terminals, pages and side chats can have several tabs; the others are one of a kind. */
export function open(kind: Kind) {
  if (kind !== "terminal" && kind !== "chat" && kind !== "browser" && kind !== "files") {
    const found = panel.tabs.find((t) => t.kind === kind);
    if (found) { if (!panel.open) toggle(true); select(found); return; }
  }
  if (kind === "terminal") openTerminal(current().cwd);
  if (kind === "browser") openTab();
  if (kind === "chat") openSideChat();
  if (kind === "sim") openSim();
  if (kind === "files") openCode(current().cwd);
  if (kind === "changes") openChanges();
  if (kind === "tasks") openTasks();
}

/* ------------------------------------------------------------------ terminal */
export function openTerminal(cwd: string, command = "") {
  const t = add("terminal", command ? command.split(" ")[0] : "Terminal");
  const css = getComputedStyle(document.body);
  const term = new Terminal({
    fontFamily: (state.settings.monoFont ? `"${state.settings.monoFont}", ` : "") + "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: state.settings.termFontSize, cursorBlink: true, scrollback: 5000,
    theme: { background: css.getPropertyValue("--bg").trim(), foreground: css.getPropertyValue("--text").trim(),
             cursor: css.getPropertyValue("--accent").trim(), selectionBackground: "#88888855" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(t.el);
  fit.fit();
  let alive = false, pending = command;
  const start = async () => {
    alive = true;
    try {
      await invoke("pty_open", { id: t.id, cwd, cols: term.cols, rows: term.rows });
      if (pending) invoke("pty_write", { id: t.id, data: pending + "\r" });
      pending = "";
    } catch (e) { term.write(String(e)); }
  };
  onPty(t.id, (data) => {
    if (data) term.write(data);
    else { alive = false; term.write("\r\n\x1b[2m[shell exited — press enter to restart]\x1b[0m\r\n"); }
  });
  term.onData((data) => {
    if (alive) invoke("pty_write", { id: t.id, data });
    else if (data === "\r") { invoke("pty_close", { id: t.id }); start(); }
  });
  term.onResize(({ cols, rows }) => invoke("pty_resize", { id: t.id, cols, rows }));
  const observer = new ResizeObserver(() => { if (t.el.offsetWidth) fit.fit(); });
  observer.observe(t.el);
  contexts.set(t.el, () => [
    { label: "Copy", disabled: !term.hasSelection(), run: () => { navigator.clipboard.writeText(term.getSelection()); } },
    { label: "Paste", run: async () => term.paste(await navigator.clipboard.readText()) },
    "-",
    { label: "Select all", run: () => term.selectAll() },
    { label: "Clear", run: () => term.clear() },
  ]);
  t.close = () => { observer.disconnect(); offPty(t.id); invoke("pty_close", { id: t.id }); term.dispose(); };
  t.focus = () => term.focus();
  start();
  term.focus();
  return t;
}

/* ------------------------------------------------------------------- browser */
export function normalise(input: string): string {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(s)) return "http://" + s;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s)) return "https://" + s;
  return state.settings.search + encodeURIComponent(s);
}

/** A page in a tab of its own; one already showing it, or one still empty, is used instead. */
export function openBrowser(url = "") {
  const tabs = panel.tabs.filter((x) => x.kind === "browser");
  const found = url ? tabs.find((x) => (x.el as any).url === normalise(url)) ?? tabs.find((x) => !(x.el as any).url) : undefined;
  if (found) {
    if (!panel.open) toggle(true);
    select(found);
    if (!(found.el as any).url) (found.el as any).go(url);
    return;
  }
  openTab(url);
}

function openTab(url = "") {
  const t = add("browser", "Browser");
  t.el.innerHTML = `<div class="bar"><button class="icon" data-nav="back">${I.back}</button><button class="icon" data-nav="forward">${I.forward}</button>
    <button class="icon" data-nav="reload">${I.retry}</button><input placeholder="Search or enter a URL (localhost:3000 works)" spellcheck="false" /></div>
    <div class="view"><div class="hint">Type an address above.</div></div>`;
  const input = t.el.querySelector("input")!, view = t.el.querySelector<HTMLElement>(".view")!;
  let made = false, opening = false;
  const rect = () => { const r = view.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  // the page is a native webview above the interface, so hide it under menus, dialogs and other tabs
  t.sync = () => {
    if (made) invoke("browser_bounds", { id: t.id, ...rect(), visible: panel.open && panel.active === t && !document.querySelector(".overlay") });
  };
  const go = async (to: string) => {
    if (!to.trim() || opening) return;
    const target = normalise(to);
    input.value = target;
    (t.el as any).url = target;
    if (made) await invoke("browser_nav", { id: t.id, action: "go", url: target });
    else {
      opening = true;
      try { await invoke("browser_open", { id: t.id, url: target, ...rect() }); made = true; view.innerHTML = ""; t.sync!(); }
      catch (e) { view.innerHTML = `<div class="hint">${esc(String(e))}</div>`; }
      opening = false;
    }
  };
  (t.el as any).go = go;
  (t.el as any).id_ = t.id;
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(input.value); });
  t.el.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((b) =>
    b.addEventListener("click", () => made && invoke("browser_nav", { id: t.id, action: b.dataset.nav })));
  onNav(t.id, (u, loading) => { if (!loading) dispatchEvent(new CustomEvent("page-loaded", { detail: t.id })); (t.el as any).url = u; input.value = u; t.title = u.replace(/^https?:\/\//, "").split("/")[0]; draw(); });
  const observer = new ResizeObserver(() => t.sync!());
  observer.observe(view);
  t.close = () => { observer.disconnect(); invoke("browser_close", { id: t.id }); };
  t.focus = () => { if (!made) input.focus(); };
  if (url || state.settings.homepage) go(url || state.settings.homepage); else input.focus();
}

/** The agents' own tab, so they never take over one of yours: resolved once the page has loaded. */
let agentTab: Tab | null = null;
export async function agentBrowser(url = ""): Promise<string> {
  const target = url ? normalise(url) : "";
  const mine = agentTab && panel.tabs.includes(agentTab) ? agentTab : null;
  if (!mine && !target) throw new Error("no page is open yet: use browser_open first");
  let tab = mine;
  const loaded = new Promise<void>((resolve) => {
    if (!target) return resolve();
    const done = (e?: Event) => { if (e && (e as CustomEvent).detail !== tab?.id) return; removeEventListener("page-loaded", done); resolve(); };
    addEventListener("page-loaded", done);
    setTimeout(done, 12_000);
  });
  if (tab) { if (!panel.open) toggle(true); select(tab); if (target) (tab.el as any).go(target); }
  else { openTab(target); tab = agentTab = panel.active!; }
  await loaded;
  await new Promise((r) => setTimeout(r, target ? 700 : 0)); // let scripts draw the page
  return (tab.el as any).id_;
}

/* ----------------------------------------------------------------- side chat */
export function openSideChat() {
  const main = current();
  const chat = newChat(main.node, main);
  if (chat === main) { // newChat reuses empties; a side chat must be a different one
    const t = add("chat", "Side chat");
    t.el.innerHTML = '<div class="hint">Send a message in the main chat first.</div>';
    return;
  }
  const t = add("chat", "Side chat");
  const view = new ChatView(chat);
  t.el.appendChild(view.el);
  t.close = () => view.destroy();
  t.focus = () => view.focus();
  view.focus();
}

/* ------------------------------------------------------------------- changes */
export type Change = { path: string; add: number; del: number; fresh: boolean };

export async function changes(cwd: string): Promise<Change[]> {
  const stat = await git(cwd, "diff", "--no-ext-diff", "--no-textconv", "--numstat", "HEAD").catch(() => "");
  const list: Change[] = stat.split("\n").filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split("\t");
    return { path: p.join("\t"), add: +a || 0, del: +d || 0, fresh: false };
  });
  const fresh = await git(cwd, "ls-files", "--others", "--exclude-standard").catch(() => "");
  for (const path of fresh.split("\n").filter(Boolean).slice(0, 300)) list.push({ path, add: 0, del: 0, fresh: true });
  return list;
}

function openChanges() {
  const t = add("changes", "Changes");
  let seq = 0;
  const load = async () => {
    const cwd = current().cwd, mine = ++seq;
    if (!t.el.firstElementChild) t.el.innerHTML = '<div class="hint">Reading changes…</div>';
    const top = await git(cwd, "rev-parse", "--show-toplevel").then((s) => s.trim()).catch(() => "");
    if (!top) { t.el.innerHTML = `<div class="hint">${I.changes}<b>No repository</b><span>${esc(shortPath(cwd))} is not under git, so there is nothing to compare against.</span></div>`; return; }
    const branch = await git(top, "branch", "--show-current").then((s) => s.trim()).catch(() => "");
    const patch = await git(top, "-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-textconv", "HEAD").catch(() => "");
    const list: FileChange[] = parsePatch(patch);
    const fresh = await git(top, "-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard").catch(() => "");
    for (const path of fresh.split("\n").filter(Boolean).slice(0, 60)) {
      const text = await invoke<string>("fs_read", { path: `${top}/${path}` }).catch(() => null);
      const lines = text === null ? [] : text.replace(/\n$/, "").split("\n");
      list.push({ path, status: "A", binary: text === null, add: lines.length, del: 0,
        patch: text === null ? "" : `@@ -0,0 +1 @@\n${lines.slice(0, 400).map((l) => "+" + l).join("\n")}` });
    }
    if (mine !== seq) return;
    const add = list.reduce((n, f) => n + f.add, 0), del = list.reduce((n, f) => n + f.del, 0);
    const WORD = { A: "New", D: "Deleted", R: "Renamed", M: "" };
    const shown = new Set([...t.el.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.dataset.path!));
    const first = !t.el.querySelector(".fcard");
    t.el.innerHTML = `<div class="top"><div><b>${list.length} file${list.length === 1 ? "" : "s"} changed</b><span class="plus">+${add.toLocaleString("en-US")}</span><span class="minus">−${del.toLocaleString("en-US")}</span></div>
      <small>${branch ? `${esc(branch)} · ` : ""}${esc(shortPath(top))}</small><span class="grow"></span>${list.length ? '<button data-fold>Collapse all</button>' : ""}<button class="icon" data-again title="Refresh">${I.retry}</button></div>
      <div class="scroll">${list.map((f, i) => {
        const cut = f.path.lastIndexOf("/");
        return `<details class="fcard" data-i="${i}" data-path="${esc(f.path)}"><summary><i class="chev">${I.chevron}</i>${icon(f.path)}<span><b>${esc(f.path.slice(cut + 1))}</b><small>${esc(f.path.slice(0, Math.max(0, cut)))}</small></span>
          ${WORD[f.status] ? `<em class="${f.status}">${WORD[f.status]}</em>` : ""}${f.binary ? "<small>binary</small>" : `<span class="plus">+${f.add}</span><span class="minus">−${f.del}</span>`}
          ${f.status === "D" ? "" : `<button class="icon" data-edit title="Open in the editor">${I.file}</button>`}</summary></details>`;
      }).join("") || `<div class="hint">${I.changes}<b>All clean</b><span>Nothing has changed since the last commit.</span></div>`}</div>`;
    const fill = (d: HTMLDetailsElement) => {
      const f = list[+d.dataset.i!];
      if (d.open && !d.querySelector(".diff, .none")) d.insertAdjacentHTML("beforeend", f.patch ? diffRows(f.patch) : '<p class="none">No text changes to show.</p>');
    };
    t.el.querySelectorAll<HTMLDetailsElement>("details").forEach((d, i) => {
      d.addEventListener("toggle", () => fill(d));
      d.open = first ? i < 3 : shown.has(d.dataset.path!);
      fill(d);
      d.querySelector("[data-edit]")?.addEventListener("click", (e) => { e.preventDefault(); openFile(`${top}/${d.dataset.path}`, top); });
    });
    t.el.querySelector("[data-again]")!.addEventListener("click", load);
    t.el.querySelector("[data-fold]")?.addEventListener("click", () => t.el.querySelectorAll("details").forEach((d) => (d.open = false)));
  };
  const again = () => { if (panel.open && panel.active === t) void load(); };
  addEventListener("reply-done", again);
  t.close = () => removeEventListener("reply-done", again);
  t.focus = () => void load();
  void load();
}

/* ---------------------------------------------------------------------- code */
const ides = new Map<Tab, Ide>();

/** The editor for one folder: a chat's own, one tab each. */
export function openCode(folder: string): Ide {
  let t = [...ides.keys()].find((x) => (x.el as any).root === folder);
  if (t) { if (!panel.open) toggle(true); select(t); return ides.get(t)!; }
  t = add("files", folder.split(/[/\\]/).filter(Boolean).pop() ?? "Code");
  (t.el as any).root = folder;
  // an editor needs more room than the other tabs
  const wide = Math.min(innerWidth - 620, innerWidth * .62);
  if (root().offsetWidth < wide) document.documentElement.style.setProperty("--panel", wide + "px");
  const editor = ide(t.el, folder, openTerminal, openBrowser);
  ides.set(t, editor);
  const again = () => { if (panel.open && panel.active === t) editor.refresh(); };
  addEventListener("focus", again);
  addEventListener("reply-done", again);
  const tab = t;
  t.close = () => { removeEventListener("focus", again); removeEventListener("reply-done", again); ides.delete(tab); editor.destroy(); };
  t.focus = () => editor.refresh();
  sync();
  return editor;
}

/** A file in the editor of the chat's folder, or of its own folder when it is outside. */
export function openFile(file: string, folder = current().cwd) {
  const base = folder.replace(/[/\\]+$/, "");
  openCode(file.startsWith(base + "/") ? base : file.replace(/\/[^/]*$/, "") || "/").open(file);
}

/* --------------------------------------------------------------------- tasks */
function openTasks() {
  const t = add("tasks", "Background tasks");
  const tick = () => {
    const rows: [string, { label: string; since?: number; stop(): void }][] = [...running.entries(),
      ...[...servers.entries()].map(([id, s]) => [id, { label: `$ ${s.command}`, stop: s.stop }] as [string, { label: string; stop(): void }])];
    t.el.innerHTML = rows.length ? `<div class="scroll rows">${rows.map(([id, r]) =>
      `<div class="entry" data-id="${id}"><i class="pulse"></i><span>${esc(r.label)}</span><small>${r.since ? Math.round((Date.now() - r.since) / 1000) + "s" : "server"}</small><button>Stop</button></div>`).join("")}</div>`
      : '<div class="hint">Nothing is running.</div>';
    t.el.querySelectorAll<HTMLElement>(".entry button").forEach((b) => b.addEventListener("click", () => { rows.find(([id]) => id === b.parentElement!.dataset.id)?.[1].stop(); }));
  };
  const timer = setInterval(tick, 1000);
  t.close = () => clearInterval(timer);
  tick();
}

/* ----------------------------------------------------------------- simulator */
type Device = { udid: string; name: string; runtime: string; booted: boolean };

async function openSim() {
  const t = add("sim", "iOS Simulator");
  t.el.innerHTML = `<div class="bar"><select></select><button data-a="boot">Boot</button><button data-a="window" title="Tap and type in the Simulator window">Open window</button>
    <button data-a="dark">Dark</button><button data-a="light">Light</button></div>
    <div class="bar"><input placeholder="Open a link on the device (https://… or myapp://…)" spellcheck="false" /></div>
    <div class="view"><div class="hint">Looking for simulators…</div></div>`;
  const select = t.el.querySelector("select")!, view = t.el.querySelector<HTMLElement>(".view")!;
  const input = t.el.querySelector("input")!;
  let devices: Device[] = [], timer = 0, closed = false;
  const hint = (s: string) => (view.innerHTML = `<div class="hint">${esc(s)}</div>`);
  const tick = async () => {
    if (closed) return;
    const d = devices.find((x) => x.udid === select.value);
    if (d?.booted && !document.hidden && panel.open && panel.active === t) {
      try {
        const data = await invoke<string>("sim_shot", { udid: d.udid });
        let img = view.querySelector("img");
        if (!img) { view.innerHTML = ""; img = view.appendChild(document.createElement("img")); }
        img.src = `data:image/jpeg;base64,${data}`;
      } catch (e) { hint(String(e)); }
    }
    if (!closed) timer = window.setTimeout(tick, 700);
  };
  const refresh = async () => {
    try { devices = await invoke<Device[]>("sim_list"); } catch (e) { hint(String(e)); return; }
    const keep = select.value;
    select.innerHTML = devices.map((d) => `<option value="${d.udid}">${d.booted ? "● " : ""}${esc(d.name)} · ${esc(d.runtime)}</option>`).join("");
    if (devices.some((d) => d.udid === keep)) select.value = keep;
    if (!devices.find((x) => x.udid === select.value)?.booted) hint("This device is off. Press Boot to mirror its screen here.");
  };
  t.el.querySelectorAll<HTMLButtonElement>("[data-a]").forEach((b) => b.addEventListener("click", async () => {
    const udid = select.value, a = b.dataset.a!;
    try {
      if (a === "boot") { hint("Booting…"); await invoke("sim_boot", { udid }); await refresh(); }
      else await invoke("sim_action", { udid, action: a === "window" ? "window" : "appearance", value: a });
    } catch (e) { hint(String(e)); }
  }));
  select.addEventListener("change", refresh);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") invoke("sim_action", { udid: select.value, action: "openurl", value: input.value.trim() }).catch((x) => hint(String(x)));
  });
  t.close = () => { closed = true; clearTimeout(timer); };
  await refresh();
  tick();
}

/** What a reply cites, with its pictures. */
export function openSources(list: Source[], images: { src: string; alt: string }[]) {
  let t = panel.tabs.find((x) => x.kind === "sources");
  if (!t) t = add("sources", "Sources");
  else { if (!panel.open) toggle(true); select(t); }
  t.el.innerHTML = `<div class="scroll">${images.length ? `<div class="gallery">${images.map((i) => `<figure><img src="${esc(i.src)}" alt="${esc(i.alt)}"><figcaption>${esc(i.alt)}</figcaption></figure>`).join("")}</div>` : ""}
    <h3>Sources</h3>${list.map((s) => `<button class="source" data-url="${esc(s.url)}">${badge(s.site)}<span><small>${esc(s.site)}</small><b data-title="${esc(s.url)}">${esc(s.title)}</b></span></button>`).join("")}</div>`;
  titles(t.el);
  t.el.querySelectorAll<HTMLElement>(".source").forEach((b) => b.addEventListener("click", () => ui.browser(b.dataset.url!)));
}

/** HTML from a reply, run in a sandboxed frame with no access to the app. */
export function openPreview(html: string) {
  let t = panel.tabs.find((x) => x.kind === "preview");
  if (!t) t = add("preview", "Preview");
  else { if (!panel.open) toggle(true); select(t); }
  const frame = document.createElement("iframe");
  t.el.replaceChildren(frame);
  void load(frame, html);
}
