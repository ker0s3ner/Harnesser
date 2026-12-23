import "@xterm/xterm/css/xterm.css";
import "katex/dist/katex.min.css";
import "./style.css";
import { activity, draw as drawActivity, toggleActivity } from "./activity";
import { initEvents } from "./api";
import { ChatView, redraw, running } from "./chat";
import { I } from "./icons";
import { closeMenus, contexts, dialog, Item, menuAt, openMenu } from "./menu";
import * as side from "./panel";
import { loadPicture } from "./background";
import { onboarding } from "./onboarding";
import { githubPage, usagePage } from "./pages";
import { projectDialog } from "./projects";
import { showUpdates, watchForUpdates } from "./updates";
import { loadCatalog, modelPicker } from "./picker";
import { refreshUsage } from "./usage";
import { ACTIONS, applyLook, combo, comboOf, preferences, pretty } from "./prefs";
import { PROVIDERS } from "./providers";
import { chatMenu, drawSidebar, setupSidebar } from "./sidebar";
import { Chat, chatById, installed, env, load, newChat, save, state, ui, usable } from "./state";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
let view: ChatView;
const current = () => view.chat;
const past: string[] = [], future: string[] = [];

function show(chat: Chat, record = true) {
  if (view?.chat.id === chat.id) { view.focus(); return; }
  if (view && record) { past.push(view.chat.id); future.length = 0; }
  view?.destroy();
  view = new ChatView(chat);
  $("#conversation").appendChild(view.el);
  refresh();
  view.focus();
}

function step(from: string[], to: string[]) {
  let chat: Chat | undefined;
  while (from.length && !chat) chat = chatById(from.pop()!);
  if (!chat || !view) return;
  to.push(view.chat.id);
  show(chat, false);
}

let lastActivity = "";
function refresh() {
  if (!view) return;
  drawSidebar();
  $("#title span").textContent = view.chat.title;
  $("#back").toggleAttribute("disabled", !past.length);
  $("#forward").toggleAttribute("disabled", !future.length);
  document.querySelectorAll<HTMLElement>("#mode button").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.settings.mode));
  document.body.classList.toggle("no-sidebar", !state.settings.sidebar);
  const key = [view.chat.id, view.chat.cwd, running.has(view.chat.id)].join();
  if (activity.open && key !== lastActivity) drawActivity();
  lastActivity = key;
}

function removeChat(chat: Chat) {
  running.get(chat.id)?.stop();
  state.chats = state.chats.filter((c) => c.id !== chat.id);
  side.panel.tabs.filter((t) => t.kind === "chat").forEach(side.close);
  if (view.chat.id === chat.id) show([...state.chats].sort((a, b) => b.updated - a.updated)[0] ?? newChat(), false);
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
    { label: "Settings…", hint: pretty(combo("prefs")), run: actions.prefs },
  ]);
}

function shell() {
  $("#app").innerHTML = `
    <aside id="sidebar"><div class="titlebar" data-tauri-drag-region></div>
      <button id="new-chat">${I.plus}<span>New chat</span></button>
      <button id="new-project">${I.folder}<span>New project</span></button>
      <label id="searchbox">${I.search}<input id="search" placeholder="Search" spellcheck="false"></label>
      <nav id="tree"></nav>
      <footer><button class="icon" id="prefs" title="Settings">${I.gear}</button><button class="icon" id="prs" title="Pull requests">${I.pr}</button>
        <button class="icon" id="issues" title="Issues">${I.issue}</button><button class="icon" id="usage" title="Usage">${I.usage}</button>
        <span></span><button class="icon" id="updates" hidden>${I.up}<b></b></button></footer></aside>
    <main><header id="head" data-tauri-drag-region><button id="title"><span></span>${I.more}</button></header><div id="conversation"></div></main>
    <aside id="activity" hidden></aside>
    <aside id="panel"></aside>
    <div id="winleft"><button class="icon" id="hide" title="Toggle sidebar">${I.sidebar}</button>
      <button class="icon" id="back" title="Back">${I.back}</button><button class="icon" id="forward" title="Forward">${I.forward}</button>
      <div id="mode"><button data-mode="chat" title="Chat">${I.chat}</button><button data-mode="code" title="Code">${I.code}</button></div></div>
    <div id="winright"><button class="icon" id="show-activity" title="Activity panel">${I.list}</button><button class="icon" id="show-panel" title="Side panel">${I.panel}</button></div>`;
  $("#new-chat").addEventListener("click", actions.new);
  $("#prefs").addEventListener("click", actions.prefs);
  $("#prs").addEventListener("click", () => githubPage("pr", current()));
  $("#issues").addEventListener("click", () => githubPage("issue", current()));
  $("#usage").addEventListener("click", usagePage);
  $("#updates").addEventListener("click", showUpdates);
  $("#new-project").addEventListener("click", () => projectDialog());
  $("#hide").addEventListener("click", actions.sidebar);
  $("#back").addEventListener("click", () => step(past, future));
  $("#forward").addEventListener("click", () => step(future, past));
  $("#show-activity").addEventListener("click", actions.activity);
  $("#show-panel").addEventListener("click", actions.panel);
  $("#title").addEventListener("click", () => menuAt($("#title"), chatMenu(current())));
  $("#mode").addEventListener("click", (e) => {
    const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]")?.dataset.mode as "chat" | "code" | undefined;
    if (mode) { state.settings.mode = mode; save(); refresh(); redraw(); }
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
  status("Finding assistants");
  Object.assign(ui, { show, refresh, modelPicker: (chat: Chat, anchor?: Element) => modelPicker(chat, anchor ?? document.querySelector(".dock .model"), () => { redraw(chat.id); refresh(); }), prefs: (tab?: string) => preferences(tab), browser: side.openBrowser,
                      preview: side.openPreview, terminal: side.openTerminal });
  shell();
  side.setup(current, (a) => pretty(combo(a)));
  setupSidebar(() => view?.chat.id ?? "", removeChat);
  side.draw();
  show([...state.chats].sort((a, b) => b.updated - a.updated)[0] ?? newChat());
  // names and effort levels for the composer, and what is left of each plan
  Promise.all([loadCatalog(), refreshUsage()]).then(() => { redraw(view.chat.id); refresh(); });

  addEventListener("contextmenu", rightClick);
  addEventListener("overlays", side.sync);
  addEventListener("resize", side.sync);
  addEventListener("setup", onboarding);
  addEventListener("wipe", () => { [...state.chats].forEach(removeChat); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") return closeMenus();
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

  if (!state.settings.onboarded) onboarding();
  watchForUpdates(() => state.settings.autoUpdate);

  // long enough to be seen, never a wait
  await new Promise((r) => setTimeout(r, Math.max(0, 900 - (performance.now() - started))));
  $("#splash").classList.add("gone");
  setTimeout(() => $("#splash").remove(), 400);
}

boot().catch((e) => {
  const p = document.querySelector("#splash p");
  if (p) p.textContent = "Harnesser failed to start: " + e;
});
