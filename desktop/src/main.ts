import "@xterm/xterm/css/xterm.css";
import "katex/dist/katex.min.css";
import "./style.css";
import { initEvents, invoke } from "./api";
import { isRunning, openChat, redraw, setOnChatsChanged, setPickModel } from "./chat";
import { esc } from "./md";
import { closePane, focused, onPaneChange, openBrowser, openSim, openTerminal, panes, syncPanes } from "./panes";
import { PROVIDERS } from "./providers";
import { Chat, chatById, env, installed, load, newChat, nodes, save, state } from "./state";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const modal = () => $("#modal");
const folded = new Set<string>(JSON.parse(localStorage.getItem("folded") ?? "[]"));

const activeChat = (): Chat | undefined => chatById(focused?.chat ?? panes.find((p) => p.chat)?.chat ?? "");

function show(chat: Chat) {
  const open = panes.find((p) => p.chat === chat.id);
  if (open) { open.focus?.(); return; }
  const target = focused?.type === "chat" ? focused : panes.find((p) => p.type === "chat");
  openChat(chat, target);
  tree();
}

function beside() {
  const chat = newChat(activeChat()?.node, activeChat());
  openChat(chat);
  syncPanes();
  tree();
}

const terminal = () => openTerminal(activeChat()?.cwd ?? env.home);

/* ------------------------------------------------------------------ sidebar */
function tree() {
  const q = $<HTMLInputElement>("#search").value.trim().toLowerCase();
  const active = activeChat()?.id;
  const row = (c: Chat, depth: number) => `<div class="item chat ${c.id === active ? "active" : ""}" style="--d:${depth}" data-chat="${c.id}">
    <i style="background:${PROVIDERS[c.provider]?.color}"></i><span>${esc(c.title)}</span>
    ${isRunning(c.id) ? '<em class="pulse"></em>' : `<button data-del="${c.id}" title="Delete chat">✕</button>`}</div>`;
  const match = (c: Chat) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q));
  const chats = state.chats.filter(match);
  if (q) { $("#tree").innerHTML = chats.map((c) => row(c, 0)).join("") || '<p class="none">No matches</p>'; return; }
  const node = (id: string, depth: number): string => {
    const n = nodes[id];
    const kids = Object.values(nodes).filter((x) => x.parent === id && x.kind !== "folder");
    const open = !folded.has(id);
    return `<div class="item node ${n.kind}" style="--d:${depth}" data-node="${id}"><b>${open ? "▾" : "▸"}</b><span>${esc(n.name)}</span>
      <button data-add="${id}" title="New chat here">＋</button></div>`
      + (open ? chats.filter((c) => c.node === id).map((c) => row(c, depth + 1)).join("") + kids.map((k) => node(k.id, depth + 1)).join("") : "");
  };
  const inbox = chats.filter((c) => !nodes[c.node]);
  $("#tree").innerHTML = `<h4>Chats</h4>${inbox.map((c) => row(c, 0)).join("")}
    ${Object.keys(nodes).length ? "<h4>Workspace</h4>" : ""}${Object.values(nodes).filter((n) => !n.parent).map((n) => node(n.id, 0)).join("")}`;
}

/* ------------------------------------------------------------------- modals */
function openModal(html: string): HTMLElement {
  const m = modal();
  m.innerHTML = `<div class="dialog">${html}</div>`;
  m.hidden = false;
  syncPanes();
  return m.firstElementChild as HTMLElement;
}
function closeModal() {
  modal().hidden = true;
  modal().innerHTML = "";
  syncPanes();
  focused?.focus?.();
}

let catalog: Promise<[string, [string, string][]][]> | null = null;
const loadCatalog = () => (catalog ??= Promise.all(installed().map(async (p) =>
  [p.key, await p.models(state.settings).catch(() => [])] as [string, [string, string][]])));

async function modelPicker(chat: Chat) {
  const d = openModal(`<input id="q" placeholder="Search models" spellcheck="false" /><div class="list"><p class="none">Looking for models…</p></div>`);
  const input = d.querySelector("input")!, list = d.querySelector<HTMLElement>(".list")!;
  input.focus();
  const all = await loadCatalog();
  if (!d.isConnected) return;
  const label = (p: string, m: string) => all.find(([k]) => k === p)?.[1].find(([id]) => id === m)?.[1] ?? (m || "Default");
  let index = 0;
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/);
    const hit = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    let html = "";
    const section = (title: string, rows: [string, string, string][]) => {
      const shown = rows.filter(([p, , text]) => hit(`${PROVIDERS[p].label} ${text}`));
      if (shown.length) html += `<h4>${esc(title)}</h4>` + shown.map(([p, m, text]) =>
        `<div class="opt ${p === chat.provider && m === chat.model ? "current" : ""}" data-p="${p}" data-m="${esc(m)}">${esc(text)}</div>`).join("");
    };
    section("Recently used", state.recent.filter(([p]) => all.some(([k]) => k === p)).map(([p, m]) => [p, m, `${PROVIDERS[p].label} · ${label(p, m)}`]));
    for (const [p, models] of all) section(PROVIDERS[p].label + (PROVIDERS[p].local ? " — on this computer" : ""), models.map(([m, t]) => [p, m, t]));
    list.innerHTML = html || '<p class="none">No matches</p>';
    index = 0;
    mark();
  };
  const opts = () => Array.from(list.querySelectorAll<HTMLElement>(".opt"));
  const mark = () => opts().forEach((o, i) => { o.classList.toggle("sel", i === index); if (i === index) o.scrollIntoView({ block: "nearest" }); });
  const choose = (o?: HTMLElement) => {
    if (!o) return;
    if (o.dataset.p !== chat.provider || o.dataset.m !== chat.model) delete chat.sessions[o.dataset.p!];
    chat.provider = o.dataset.p!;
    chat.model = o.dataset.m!;
    save(); closeModal(); redraw(chat.id); tree();
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); index = Math.max(0, Math.min(opts().length - 1, index + (e.key === "ArrowDown" ? 1 : -1))); mark(); }
    if (e.key === "Enter") choose(opts()[index]);
  });
  list.addEventListener("click", (e) => choose((e.target as HTMLElement).closest<HTMLElement>(".opt") ?? undefined));
  draw();
}

function settingsDialog() {
  const s = state.settings;
  const d = openModal(`<h2>Settings</h2>
    <label>Theme<select id="theme"><option value="dark">Dark</option><option value="light">Light</option></select></label>
    <label>Default provider<select id="provider">${installed().map((p) => `<option value="${p.key}">${p.label}</option>`).join("")}</select></label>
    <label>Default folder<input id="home" placeholder="${esc(env.home)}" /></label>
    <label class="check"><input type="checkbox" id="yolo" /> YOLO: skip permission prompts and sandboxes</label>
    <label class="check"><input type="checkbox" id="memory" /> Share memory with every assistant</label>
    <label>Standing instructions<textarea id="instructions" rows="5" placeholder="Sent with every conversation"></textarea></label>
    <label>Ollama address<input id="ollama" /></label><label>LM Studio address<input id="lmstudio" /></label>
    <p class="none">Found: ${installed().map((p) => p.label).join(", ") || "no assistants"} · ${env.os} ${env.arch}</p>
    <div class="row end"><button data-x>Cancel</button><button class="primary" data-ok>Save</button></div>`);
  const f = (id: string) => d.querySelector<HTMLInputElement>("#" + id)!;
  for (const k of ["theme", "provider", "home", "instructions", "ollama", "lmstudio"] as const) f(k).value = s[k];
  f("yolo").checked = s.yolo;
  f("memory").checked = s.memory;
  d.querySelector("[data-x]")!.addEventListener("click", closeModal);
  d.querySelector("[data-ok]")!.addEventListener("click", () => {
    Object.assign(s, { theme: f("theme").value, provider: f("provider").value, home: f("home").value.trim(), yolo: f("yolo").checked,
      memory: f("memory").checked, instructions: f("instructions").value.slice(0, 8000), ollama: f("ollama").value.trim(), lmstudio: f("lmstudio").value.trim() });
    catalog = null;
    document.body.dataset.theme = s.theme;
    save(); closeModal(); panes.forEach((p) => p.chat && redraw(p.chat));
  });
}

const PASTE_PROMPT = "List everything you remember about me: who I am, my preferences, my projects, and corrections I've given you. One fact per line, no commentary. Leave out passwords, keys and other secrets.";
const SECRET = /(sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY|(password|passwd|api[_-]?key|token|secret)\s*[:=]\s*\S+)/i;

async function memoryDialog() {
  const facts = await invoke<string>("store_read", { name: "memory/facts.md" });
  const d = openModal(`<h2>Memory</h2><p class="none">Every assistant gets these facts at the start of a conversation.</p>
    <pre class="facts">${esc(facts.split("\n").filter((l) => l.startsWith("- ")).join("\n") || "Nothing yet.")}</pre>
    <h3>Import from another assistant</h3>
    <p class="none">Copy the prompt, paste it into ChatGPT, Claude or Gemini, then paste the reply below.</p>
    <div class="row"><button data-copy>Copy prompt</button><button data-scan>Scan this computer</button></div>
    <textarea id="paste" rows="5" placeholder="Paste the reply here, one fact per line"></textarea>
    <div class="found"></div>
    <div class="row end"><button data-x>Close</button><button class="primary" data-add>Review</button></div>`);
  const found = d.querySelector<HTMLElement>(".found")!, paste = d.querySelector<HTMLTextAreaElement>("#paste")!;
  d.querySelector("[data-x]")!.addEventListener("click", closeModal);
  d.querySelector("[data-copy]")!.addEventListener("click", (e) => { navigator.clipboard.writeText(PASTE_PROMPT); (e.target as HTMLElement).textContent = "Copied"; });
  // nothing is saved until it has been shown with a checkbox
  const review = (lines: { text: string; from: string }[]) => {
    const known = new Set(facts.toLowerCase().split("\n").map((l) => l.slice(2).trim()));
    const fresh = lines.map((l) => ({ ...l, text: l.text.replace(/^\s*([-*•]|\d+\.)\s*/, "").trim() }))
      .filter((l) => l.text.length > 3 && !l.text.startsWith("#") && !known.has(l.text.toLowerCase()) && !SECRET.test(l.text)).slice(0, 300);
    found.innerHTML = fresh.length
      ? fresh.map((l) => `<label class="check"><input type="checkbox" checked value="${esc(l.text.slice(0, 400))}"/> <span>${esc(l.text.slice(0, 400))} <small>${esc(l.from)}</small></span></label>`).join("")
        + '<button class="primary" data-save>Save checked facts</button>'
      : '<p class="none">Nothing new to import.</p>';
    found.querySelector("[data-save]")?.addEventListener("click", async () => {
      const chosen = Array.from(found.querySelectorAll<HTMLInputElement>("input:checked")).map((i) => `- ${i.value}\n`);
      if (chosen.length) await invoke("memory_append", { text: "\n" + chosen.join("") });
      memoryDialog();
    });
  };
  d.querySelector("[data-add]")!.addEventListener("click", () => review(paste.value.split("\n").map((text) => ({ text, from: "pasted" }))));
  d.querySelector("[data-scan]")!.addEventListener("click", async () => {
    const files = await invoke<{ source: string; text: string }[]>("import_scan");
    review(files.flatMap((f) => f.text.replace(/^---[\s\S]*?\n---/, "").split("\n").map((text) => ({ text, from: f.source }))));
  });
}

/* --------------------------------------------------------------------- boot */
async function boot() {
  await initEvents();
  await load();
  document.body.dataset.theme = state.settings.theme;
  document.body.classList.add(env.os);
  setOnChatsChanged(tree);
  setPickModel(modelPicker);
  onPaneChange(tree);

  const first = [...state.chats].sort((a, b) => b.updated - a.updated)[0];
  openChat(first ?? newChat());
  tree();
  loadCatalog();

  $("#new-chat").addEventListener("click", () => { show(newChat()); save(); });
  $("#search").addEventListener("input", tree);
  $("#open-settings").addEventListener("click", settingsDialog);
  $("#open-memory").addEventListener("click", memoryDialog);
  $("#tree").addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const add = t.closest<HTMLElement>("[data-add]")?.dataset.add;
    const del = t.closest<HTMLElement>("[data-del]");
    const chat = t.closest<HTMLElement>("[data-chat]")?.dataset.chat;
    const node = t.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (add) show(newChat(add, activeChat()));
    else if (del) {
      if (!del.classList.contains("sure")) { del.classList.add("sure"); del.textContent = "Delete?"; return; }
      state.chats = state.chats.filter((c) => c.id !== del.dataset.del);
      const open = panes.find((p) => p.chat === del.dataset.del);
      if (open) openChat(state.chats[0] ?? newChat(), open);
      save(); tree();
    } else if (chat) show(chatById(chat)!);
    else if (node) {
      folded.has(node) ? folded.delete(node) : folded.add(node);
      localStorage.setItem("folded", JSON.stringify([...folded]));
      tree();
    }
  });
  $("#panes").addEventListener("click", (e) => {
    const open = (e.target as HTMLElement).closest<HTMLElement>("[data-open]")?.dataset.open;
    if (open === "chat") beside();
    if (open === "terminal") terminal();
    if (open === "browser") openBrowser();
    if (open === "sim") openSim();
  });
  modal().addEventListener("mousedown", (e) => { if (e.target === modal()) closeModal(); });
  addEventListener("resize", syncPanes);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal().hidden) return closeModal();
    const mod = env.os === "macos" ? e.metaKey : e.ctrlKey && (e.shiftKey || !(e.target as HTMLElement).closest(".terminal"));
    if (!mod) return;
    const keys: Record<string, () => void> = {
      n: () => show(newChat()), "\\": beside, j: terminal, b: () => openBrowser(), w: () => focused && closePane(focused),
      k: () => { const c = activeChat(); if (c) modelPicker(c); }, ",": settingsDialog,
    };
    const run = keys[e.key.toLowerCase()];
    if (run) { e.preventDefault(); run(); }
  }, true);
}

boot().catch((e) => { document.body.textContent = "aiterm failed to start: " + e; });
