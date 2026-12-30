import { fnKeys } from "./keys";
import { listen } from "@tauri-apps/api/event";
import "@xterm/xterm/css/xterm.css";
import "katex/dist/katex.min.css";
import "./style.css";
import { activity, draw as drawActivity, toggleActivity } from "./activity";
import { initEvents } from "./api";
import { ChatView, redraw, running } from "./chat";
import { forget } from "./queue";
import { watchResets } from "./resets";
import { setupGifts } from "./gifts";
import { I } from "./icons";
import { syncNotes } from "./memory";
import { closeMenus, contexts, dialog, Item, menuAt, openMenu } from "./menu";
import * as side from "./panel";
import { palette } from "./palette";
import { loadPicture } from "./background";
import { boardPage } from "./board";
import { walker } from "./buddies";
import { onboarding } from "./onboarding";
import { githubPage } from "./pages";
import { usagePage } from "./usageview";
import { showUpdates, watchForUpdates } from "./updates";
import { teamPage, watchTeam } from "./team";
import { greetUpdate } from "./whatsnew";
import { loadCatalog, modelPicker } from "./picker";
import { refreshUsage } from "./usage";
import { editLayout } from "./layout";
import { ACTIONS, applyLook, combo, comboOf, preferences, pretty } from "./prefs";
import { PROVIDERS } from "./providers";
import { hostRemote } from "./remote-host";
import { chatMenu, drawSidebar, setupSidebar } from "./sidebar";
import { Chat, chatById, installed, env, Kind, load, newChat, save, state, ui, usable } from "./state";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
let view: ChatView;
const current = () => view.chat;

/** The chat last open on each side of the Chat/Code switch. */
const lastOpen: Partial<Record<Kind, string>> = {};
const latest = (kind: Kind) => {
  const open = state.chats.filter((c) => c.kind === kind && !c.archived);
  return open.find((c) => c.id === lastOpen[kind]) ?? open.sort((a, b) => b.updated - a.updated)[0] ?? newChat("", undefined, kind);
};

function show(chat: Chat) {
  state.settings.mode = chat.kind;
  lastOpen[chat.kind] = chat.id;
  if (chat.unread) { chat.unread = false; save(); }
  if (view?.chat.id === chat.id) { refresh(); view.focus(); return; }
  view?.destroy();
  view = new ChatView(chat);
  $("#conversation").appendChild(view.el);
  refresh();
  view.focus();
}

let lastActivity = "";
function refresh() {
  if (!view) return;
  // the setting can also change from Settings or the welcome screen
  if (view.chat.kind !== state.settings.mode) return show(latest(state.settings.mode));
  $("#new-chat span").textContent = state.settings.mode === "code" ? "New session" : "New chat";
  drawSidebar();
  for (const id of ["prs", "issues", "tasks", "usage"]) $("#" + id).hidden = state.settings.hideNav.includes(id);
  $("#title span").textContent = view.chat.title;
  document.querySelectorAll<HTMLElement>("#mode button").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.settings.mode));
  document.body.classList.toggle("no-sidebar", !state.settings.sidebar);
  const key = [view.chat.id, view.chat.cwd, running.has(view.chat.id)].join();
  if (activity.open && key !== lastActivity) drawActivity();
  lastActivity = key;
}

function removeChat(chat: Chat) {
  forget(chat.id);
  running.get(chat.id)?.stop();
  state.chats = state.chats.filter((c) => c.id !== chat.id);
  side.panel.tabs.filter((t) => t.kind === "chat").forEach(side.close);
  if (view.chat.id === chat.id) show(latest(chat.kind));
  save();
  refresh();
}

/* ------------------------------------------------------------------- window */
const actions: Record<string, () => void> = {
  new: () => show(newChat()),
  sidebar: () => { state.settings.sidebar = !state.settings.sidebar; save(); refresh(); side.sync(); },
  panel: () => { side.toggle(); drawActivity(); },
  activity: () => toggleActivity(),
  changes: () => side.open("changes"), browser: () => side.open("browser"), files: () => side.open("files"),
  terminal: () => side.open("terminal"), sidechat: () => side.open("chat"),
  model: () => ui.modelPicker(current()), prefs: () => preferences(),
  find: () => view.search.open(),
  palette: () => palette(Object.entries(ACTIONS).filter(([a]) => a !== "palette").map(([a, [label]]) => ({ label, hint: pretty(combo(a)), run: () => actions[a]() }))),
};

function editMenu(field: HTMLInputElement | HTMLTextAreaElement): Item[] {
  const has = field.selectionStart !== field.selectionEnd;
  const run = (command: string, text?: string) => () => { field.focus(); document.execCommand(command, false, text); };
  return [
    { label: "Cut", disabled: !has, run: run("cut") },
    { label: "Copy", disabled: !has, run: run("copy") },
    { label: "Paste", run: async () => run("insertText", await navigator.clipboard.readText())() },
    "-",
    { label: "Select all", run: () => { field.focus(); field.select(); } },
  ];
}

function rightClick(e: MouseEvent) {
  e.preventDefault();
  let t = e.target as HTMLElement;
  closeMenus();
  if (t.matches("textarea, input:not([type=checkbox]):not([type=color])") && !t.closest(".xterm")) {
    return openMenu(e.clientX, e.clientY, editMenu(t as HTMLInputElement));
  }
  for (let el: Element | null = t; el; el = el.parentElement) {
    const menu = contexts.get(el);
    const items = menu?.(t) ?? [];
    if (items.length) return openMenu(e.clientX, e.clientY, items);
  }
  openMenu(e.clientX, e.clientY, [
    { label: "New chat", hint: pretty(combo("new")), run: actions.new },
    { label: "Open terminal", hint: pretty(combo("terminal")), run: actions.terminal },
    { label: "Open browser", hint: pretty(combo("browser")), run: actions.browser },
    "-",
    { label: "Edit layout", run: editLayout },
    { label: "Settings…", hint: pretty(combo("prefs")), run: actions.prefs },
  ]);
}

function shell() {
  $("#app").innerHTML = `
    <aside id="sidebar"><div class="titlebar" data-tauri-drag-region></div>
      <button id="new-chat">${I.plus}<span>New chat</span></button>
      <label id="searchbox">${I.search}<input id="search" placeholder="Search" spellcheck="false"></label>
      <nav id="tree"></nav><div id="picked" hidden></div>
      <footer><button class="icon" id="prefs" title="Settings">${I.gear}</button><button class="icon" id="prs" title="Pull requests">${I.pr}</button>
        <button class="icon" id="issues" title="Issues">${I.issue}</button><button class="icon" id="tasks" title="Tasks">${I.board}</button><button class="icon" id="usage" title="Usage">${I.usage}</button>
        <button class="icon" id="team" title="Team">${I.team}</button>
        <span></span><button class="icon" id="letters" title="Letters" hidden>${I.mail}<b></b></button><button class="icon" id="updates" hidden>${I.up}<b></b></button></footer></aside>
    <main><header id="head" data-tauri-drag-region><button id="title"><span></span>${I.more}</button></header><div id="conversation"></div></main>
    <div id="side-grip" title="Drag to resize"></div>
    <aside id="activity" hidden></aside>
    <aside id="panel"></aside>
    <div id="winleft"><button class="icon" id="hide" title="Toggle sidebar">${I.sidebar}</button>
      <div id="mode"><button data-mode="code" title="Code">${I.code}</button><button data-mode="chat" title="Chat">${I.chat}</button></div></div>
    <div id="winright"><button class="icon" id="show-activity" title="Activity panel">${I.list}</button><button class="icon" id="show-panel" title="Side panel">${I.panel}</button></div>`;
  $("#new-chat").addEventListener("click", actions.new);
  const grip = $("#side-grip");
  grip.addEventListener("pointerdown", (e) => {
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging");
    const move = (m: PointerEvent) => { state.settings.sideWidth = Math.round(Math.max(200, Math.min(460, state.settings.sideRight ? innerWidth - m.clientX : m.clientX))); applyLook(); side.sync(); };
    const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); document.body.classList.remove("dragging"); save(); };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });
  $("#prefs").addEventListener("click", actions.prefs);
  $("#prs").addEventListener("click", () => githubPage("pr", current()));
  $("#issues").addEventListener("click", () => githubPage("issue", current()));
  $("#usage").addEventListener("click", () => usagePage());
  addEventListener("limits", () => usagePage("limits"));
  $("#tasks").addEventListener("click", boardPage);
  $("#team").addEventListener("click", teamPage);
  $("#updates").addEventListener("click", showUpdates);
  $("#hide").addEventListener("click", actions.sidebar);
  $("#show-activity").addEventListener("click", actions.activity);
  $("#show-panel").addEventListener("click", actions.panel);
  $("#title").addEventListener("click", () => menuAt($("#title"), chatMenu(current())));
  $("#mode").addEventListener("click", (e) => {
    const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]")?.dataset.mode as "chat" | "code" | undefined;
    if (mode && mode !== state.settings.mode) { show(latest(mode)); save(); }
  });
}

async function boot() {
  const started = performance.now();
  const status = (s: string) => ($("#splash p").textContent = s);
  status("Loading your chats");
  await initEvents();
  await load();
  await loadPicture();
  applyLook();
  document.body.classList.add(env.os);
  // one of each, hopping in along the bar (the season's easter eggs apply to them too)
  $("#splash .parade").innerHTML = ["claude", "codex", "antigravity", "opencode", "ollama", "qwen", "lmstudio"].map((p) => walker(p)).join("");
  status("Finding assistants");
  Object.assign(ui, { show, refresh, active: () => view.chat.id, reference: (path: string) => view.reference(path), modelPicker: (chat: Chat, anchor?: Element) => modelPicker(chat, anchor ?? document.querySelector(".dock .model"), () => { redraw(chat.id); refresh(); }), prefs: (tab?: string) => preferences(tab), browser: side.openBrowser,
                      preview: side.openPreview, agentBrowser: side.agentBrowser, sources: side.openSources, file: side.openFile, terminal: side.openTerminal });
  shell();
  fnKeys();
  side.setup(current, (a) => pretty(combo(a)));
  // `open` and $BROWSER in agents and terminals arrive here (opener.rs)
  void listen<string>("open-url", (e) => side.openBrowser(e.payload));
  void listen<string>("open-file", (e) => side.openFile(e.payload));
  setupSidebar(() => view?.chat.id ?? "", removeChat);
  side.draw();
  show(latest(state.settings.mode));
  // names and effort levels for the composer, and what is left of each plan
  Promise.all([loadCatalog(), refreshUsage()]).then(() => { redraw(view.chat.id); refresh(); });

  addEventListener("draft", (e) => { view.input.value = (e as CustomEvent<string>).detail; view.input.dispatchEvent(new Event("input")); view.focus(); });
  addEventListener("contextmenu", rightClick);
  addEventListener("overlays", side.sync);
  addEventListener("resize", side.sync);
  addEventListener("setup", onboarding);
  addEventListener("wipe", () => { [...state.chats].forEach(removeChat); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      // with something open, Esc only closes that
      const open = document.querySelector(".menu, .modal, .onboard:not([hidden])");
      closeMenus();
      if (!open && !(e.target as HTMLElement).closest("input, textarea, .xterm, .cm-editor")) running.get(current().id)?.stop();
      return;
    }
    if (document.querySelector(".onboard:not([hidden])")) return; // no shortcuts behind the welcome screen
    // on Windows, plain Ctrl shortcuts belong to the shell while a terminal is focused
    if (env.os !== "macos" && !e.shiftKey && (e.target as HTMLElement).closest(".xterm")) return;
    const pressed = comboOf(e);
    const action = Object.keys(ACTIONS).find((a) => combo(a) === pressed);
    if (action) { e.preventDefault(); actions[action](); }
  }, true);
  // close the activity popover on an outside click
  addEventListener("mousedown", (e) => {
    const t = e.target as HTMLElement;
    if (activity.open && side.panel.open && !t.closest("#activity, #show-activity, .menu, .modal")) toggleActivity(false);
  }, true);

  const fresh = !state.settings.onboarded;
  if (fresh) onboarding();
  watchForUpdates(() => state.settings.autoUpdate);
  watchTeam();
  watchResets();
  void hostRemote();
  void syncNotes();
  setInterval(syncNotes, 3_600_000);
  void setupGifts();

  // long enough to be seen, never a wait
  await new Promise((r) => setTimeout(r, Math.max(0, 1600 - (performance.now() - started))));
  $("#splash").classList.add("gone");
  setTimeout(() => $("#splash").remove(), 400);
  greetUpdate(fresh);
}

boot().catch((e) => {
  const p = document.querySelector("#splash p");
  if (p) p.textContent = "Harnesser failed to start: " + e;
});
