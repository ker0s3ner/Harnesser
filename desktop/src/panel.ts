// The right-hand side panel: tabs for Simulator, changes, browser, files, terminal, side chat, tasks, preview.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke, offPty, onNav, onPty, uid } from "./api";
import { servers } from "./agent";
import { ChatView, git, running } from "./chat";
import { I } from "./icons";
import { badge, Source } from "./sources";
import { diffRows } from "./diff";
import { esc, render } from "./md";
import { confirmBox, contexts, Item, menuAt } from "./menu";
import { Chat, env, newChat, shortPath, state, ui } from "./state";

export type Kind = "sim" | "changes" | "browser" | "files" | "terminal" | "chat" | "tasks" | "preview" | "sources";
type Tab = { id: string; kind: Kind; title: string; el: HTMLElement; close(): void; sync?(): void; focus?(): void };

export const KINDS: { kind: Kind; label: string; icon: string; key?: string }[] = [
  { kind: "sim", label: "iOS Simulator", icon: I.phone },
  { kind: "changes", label: "Changes", icon: I.changes, key: "changes" },
  { kind: "browser", label: "Browser", icon: I.globe, key: "browser" },
  { kind: "files", label: "Files", icon: I.folder, key: "files" },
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

/** Terminals and side chats can have several tabs; the others are one of a kind. */
export function open(kind: Kind) {
  if (kind !== "terminal" && kind !== "chat") {
    const found = panel.tabs.find((t) => t.kind === kind);
    if (found) { if (!panel.open) toggle(true); select(found); return; }
  }
  if (kind === "terminal") openTerminal(current().cwd);
  if (kind === "browser") openBrowser();
  if (kind === "chat") openSideChat();
  if (kind === "sim") openSim();
  if (kind === "files") openFiles();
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

export function openBrowser(url = "") {
  const found = panel.tabs.find((x) => x.kind === "browser");
  if (found) {
    if (!panel.open) toggle(true);
    select(found);
    if (url) (found.el as any).go(url);
    return;
  }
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
  onNav(t.id, (u, loading) => { if (!loading) dispatchEvent(new Event("page-loaded")); input.value = u; t.title = u.replace(/^https?:\/\//, "").split("/")[0]; draw(); });
  const observer = new ResizeObserver(() => t.sync!());
  observer.observe(view);
  t.close = () => { observer.disconnect(); invoke("browser_close", { id: t.id }); };
  t.focus = () => { if (!made) input.focus(); };
  if (url || state.settings.homepage) go(url || state.settings.homepage); else input.focus();
}

/** The browser tab for an agent: opened or brought forward, and resolved once the page has loaded. */
export async function agentBrowser(url = ""): Promise<string> {
  const target = url ? normalise(url) : "";
  const loaded = new Promise<void>((resolve) => {
    const done = () => { removeEventListener("page-loaded", done); resolve(); };
    if (!target) return resolve();
    addEventListener("page-loaded", done);
    setTimeout(done, 12_000);
  });
  const existing = panel.tabs.find((x) => x.kind === "browser");
  openBrowser(target);
  const tab = panel.tabs.find((x) => x.kind === "browser")!;
  if (!existing && !target) throw new Error("no page is open yet: use browser_open first");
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
  const load = async () => {
    const cwd = current().cwd;
    t.el.innerHTML = '<div class="hint">Reading changes…</div>';
    const top = await git(cwd, "rev-parse", "--show-toplevel").then((s) => s.trim()).catch(() => "");
    if (!top) { t.el.innerHTML = `<div class="hint">${esc(shortPath(cwd))} is not a git repository.</div>`; return; }
    const list = await changes(top);
    t.el.innerHTML = `<div class="bar"><span class="grow">${list.length} changed file${list.length === 1 ? "" : "s"} in ${esc(shortPath(top))}</span>
      <button class="icon" title="Refresh">${I.retry}</button></div><div class="scroll">${list.map((c, i) =>
      `<details data-i="${i}"><summary><span>${esc(c.path)}</span>${c.fresh ? "<em>new</em>" : `<b class="plus">+${c.add}</b><b class="minus">−${c.del}</b>`}</summary><pre></pre></details>`).join("")
      || '<div class="hint">Nothing has changed.</div>'}</div>`;
    t.el.querySelector(".bar button")!.addEventListener("click", load);
    t.el.querySelectorAll<HTMLDetailsElement>("details").forEach((d) => d.addEventListener("toggle", async () => {
      const c = list[+d.dataset.i!], pre = d.querySelector("pre")!;
      if (!d.open || pre.textContent) return;
      const text = c.fresh ? await invoke<string>("fs_read", { path: `${top}/${c.path}` }).then((s) => s.replace(/^/gm, "+")).catch(String)
        : await git(top, "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", c.path).catch(String);
      // git's headers go; a new file has none, so it gets a hunk of its own
      const start = text.indexOf("\n@@");
      pre.innerHTML = diffRows(c.fresh ? `@@ -0,0 +1 @@\n${text}` : start < 0 ? text : text.slice(start + 1).replace(/\n$/, ""));
    }));
  };
  t.focus = () => {};
  load();
}

/* --------------------------------------------------------------------- files */
type Entry = { name: string; dir: boolean; size: number };

/** Shows one file in the Files tab. */
export function openFile(file: string) {
  let t = panel.tabs.find((x) => x.kind === "files");
  if (!t) openFiles(file);
  else { if (!panel.open) toggle(true); select(t); (t.el as any).read(file); }
}

function openFiles(first = "") {
  const t = add("files", "Files");
  let path = first ? first.replace(/[/\\][^/\\]*$/, "") : current().cwd;
  const list = async () => {
    let entries: Entry[];
    try { entries = await invoke<Entry[]>("fs_list", { path }); } catch (e) { t.el.innerHTML = `<div class="hint">${esc(String(e))}</div>`; return; }
    t.el.innerHTML = `<div class="bar"><button class="icon" data-up title="Parent folder">${I.back}</button><span class="grow">${esc(shortPath(path))}</span>
      <button class="icon" data-re title="Refresh">${I.retry}</button></div><div class="scroll rows">${entries.map((e, i) =>
      `<div class="entry" data-i="${i}">${e.dir ? I.folder : I.file}<span>${esc(e.name)}</span></div>`).join("") || '<div class="hint">Empty folder.</div>'}</div>`;
    t.el.querySelector("[data-up]")!.addEventListener("click", () => { path = path.replace(/[/\\][^/\\]+[/\\]?$/, "") || "/"; list(); });
    t.el.querySelector("[data-re]")!.addEventListener("click", list);
    t.el.querySelectorAll<HTMLElement>(".entry").forEach((row) => {
      const e = entries[+row.dataset.i!], full = `${path.replace(/\/$/, "")}/${e.name}`;
      row.addEventListener("click", () => { if (e.dir) { path = full; list(); } else read(full); });
      contexts.set(row, (): Item[] => [
        { label: "Open", run: () => row.click() },
        { label: "Copy path", run: () => { navigator.clipboard.writeText(full); } },
        { label: e.dir ? "Open terminal here" : "Open terminal in folder", run: () => openTerminal(e.dir ? full : path) },
      ]);
    });
  };
  const read = async (file: string) => {
    const text = await invoke<string>("fs_read", { path: file }).catch((e) => `Can't show this file: ${e}`);
    t.el.innerHTML = `<div class="bar"><button class="icon" title="Back">${I.back}</button><span class="grow">${esc(shortPath(file))}</span></div>
      <div class="scroll">${/\.md$/i.test(file) ? `<div class="msg ai doc">${render(text)}</div>` : `<pre class="source">${esc(text)}</pre>`}</div>`;
    t.el.querySelector(".bar button")!.addEventListener("click", list);
    t.el.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); if (/^https?:/.test(a.href)) ui.browser(a.href); }));
  };
  (t.el as any).read = read;
  if (first) read(first); else list();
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
    <h3>Sources</h3>${list.map((s) => `<button class="source" data-url="${esc(s.url)}">${badge(s.site)}<span><small>${esc(s.site)}</small><b>${esc(s.title)}</b></span></button>`).join("")}</div>`;
  t.el.querySelectorAll<HTMLElement>(".source").forEach((b) => b.addEventListener("click", () => ui.browser(b.dataset.url!)));
}

/** HTML from a reply, run in a sandboxed frame with no access to the app. */
export function openPreview(html: string) {
  let t = panel.tabs.find((x) => x.kind === "preview");
  if (!t) t = add("preview", "Preview");
  else { if (!panel.open) toggle(true); select(t); }
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = html;
  t.el.replaceChildren(frame);
}
