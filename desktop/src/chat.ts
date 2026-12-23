// A chat: transcript and composer. Used by the main column and by side chats.
import { pickFolder } from "./projects";
import { invoke, onProc, uid } from "./api";
import { I } from "./icons";
import { esc, render } from "./md";
import { contexts, Item, menuAt } from "./menu";
import { chart } from "./chart";
import { dictate } from "./voice";
import { chipCards, chips, loadSkills } from "./chips";
import { cite, hoverCards, Source } from "./sources";
import { Ev, PROVIDERS, Turn } from "./providers";
import { buddy, walker, walkerFrames } from "./buddies";
import { cap, effortsFor, loadCatalog, modelName } from "./picker";
import { exhausted, refreshUsage, windows } from "./usage";
import { briefing, Chat, chatById, env, foldersOf, installed, Msg, nodes, save, shortPath, state, ui } from "./state";
import { modelTitle, quickTitle } from "./titles";

type Running = { stop(): void; input?(text: string): void; label: string; since: number; phase?: string };
export const running = new Map<string, Running>();
const views = new Set<ChatView>();
export const redraw = (chatId?: string) => views.forEach((v) => (!chatId || v.chat.id === chatId) && v.draw());

const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;

export async function git(cwd: string, ...args: string[]): Promise<string> {
  // a repository's own config must not be able to run programs just because we looked at it
  return invoke<string>("proc_capture", { bin: "git", args: ["-C", cwd, "-c", "core.fsmonitor=false", ...args] });
}

/** What this app can draw, told to every assistant. */
const GUIDE = [
  "You are answering inside Harnesser, a desktop app that renders Markdown, LaTeX ($inline$ and $$display$$) and native charts.",
  "For a graph or chart, do not generate image files. Write a fenced block tagged chart containing only JSON:",
  '{"type":"line", "bar" or "scatter","title":"...","xLabel":"...","yLabel":"... (unit)","x":[labels or numbers],"series":[{"name":"...","data":[numbers, one per x],"labels":["name of a notable point or empty"]}],"log":false,"trend":false,"source":"where the data is from"}',
  "At most 4 series and one shared y axis. Always name both axes. Use log for values spanning many orders of magnitude, trend for a fitted line, and label only a few notable points.",
  "When you use facts from the web, cite each one right after its sentence as a Markdown link [Site name](https://...), using only addresses you actually opened or found.",
  "To illustrate, you may embed ![description](https://upload.wikimedia.org/...) images, only with addresses you actually found.",
].join("\n");

export function ago(at?: number): string {
  if (!at) return "";
  const s = (Date.now() - at) / 1000;
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(at).toLocaleDateString();
}

export class ChatView {
  log!: HTMLElement; input!: HTMLTextAreaElement; files: Turn["images"] = []; queued = false; branch = ""; shown = -1;
  el = document.createElement("div");

  constructor(public chat: Chat) {
    this.el.className = "chat";
    this.el.innerHTML = `<div class="log"></div>
      <div class="hero"><div class="mark"><img src="/mark.png" alt=""></div><h1></h1></div>
      <div class="dock"><div class="composer">${walker()}<div class="heard" hidden></div><div class="chips"></div>
        <textarea rows="1"></textarea>
        <div class="row status">
          <button class="icon" data-a="attach" title="Attach images">${I.plus}</button>
          <button data-a="folder" class="folder"></button><button data-a="branch" class="branch" hidden></button>
          <button data-a="yolo" class="yolo"></button><span class="grow"></span>
          <span class="meter"></span><button data-a="model" class="model"></button><button data-a="effort" class="effort"></button>
          <button class="icon mic" data-a="mic" title="Dictate (⌘⇧D)">${I.mic}</button><button class="send" data-a="send" title="Send"></button>
        </div></div></div>
      <input type="file" accept="image/*" multiple hidden />`;
    this.log = this.el.querySelector(".log")!;
    this.input = this.el.querySelector("textarea")!;
    const picker = this.el.querySelector<HTMLInputElement>("input[type=file]")!;
    this.input.addEventListener("input", () => this.fit());
    this.input.addEventListener("keydown", (e) => {
      const send = state.settings.enterSends ? !e.shiftKey : e.metaKey || e.ctrlKey;
      if (e.key === "Enter" && send && !e.isComposing) { e.preventDefault(); this.send(); }
      if (e.key === "Escape") running.get(this.chat.id)?.stop();
      if (e.key.toLowerCase() === "d" && e.shiftKey && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void this.mic(); }
    });
    this.input.addEventListener("paste", (e) => this.addFiles(e.clipboardData?.files));
    this.el.addEventListener("dragover", (e) => e.preventDefault());
    this.el.addEventListener("drop", (e) => { e.preventDefault(); this.addFiles(e.dataTransfer?.files); });
    picker.addEventListener("change", () => { this.addFiles(picker.files); picker.value = ""; });
    const controls = (e: Event) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-a]");
      const a = b?.dataset.a;
      if (a === "attach") picker.click();
      if (a === "mic") void this.mic();
      if (a === "model") ui.modelPicker(this.chat, b!);
      if (a === "effort") menuAt(b!, ["", ...effortsFor(this.chat.provider, this.chat.model)].map((x) => ({ label: cap(x), level: x, checked: this.chat.effort === x, run: () => { this.chat.effort = x; save(); this.status(); } })));
      if (a === "yolo") { state.settings.yolo = !state.settings.yolo; save(); redraw(); }
      if (a === "folder") menuAt(b!, this.folderItems());
      if (a === "branch") navigator.clipboard.writeText(this.branch);
      if (a === "send") running.has(this.chat.id) && !this.input.value ? running.get(this.chat.id)!.stop() : this.send();
    };
    this.el.querySelector(".dock")!.addEventListener("click", controls);
    this.el.querySelector(".hero")!.addEventListener("click", controls);
    this.log.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const held = t.closest<HTMLElement>("button.held");
      if (held) {
        e.preventDefault();
        const img = document.createElement("img");
        img.src = held.dataset.src!;
        img.alt = held.dataset.alt!;
        held.replaceWith(img);
        return;
      }
      const sources = t.closest<HTMLElement>('[data-m="sources"]');
      if (sources) {
        const msg = sources.closest<HTMLElement>(".msg")!;
        ui.sources(JSON.parse(sources.dataset.list!) as Source[], [...msg.querySelectorAll<HTMLImageElement>("img[src]")].map((i) => ({ src: i.src, alt: i.alt })));
        return;
      }
      const file = t.closest<HTMLElement>(".fchip[data-file]")?.dataset.file;
      if (file) {
        const full = /^(\/|[A-Za-z]:)/.test(file) ? file : file.startsWith("~/") ? env.home + file.slice(1) : `${this.chat.cwd.replace(/\/$/, "")}/${file}`;
        ui.file(full);
        return;
      }
      const link = t.closest("a");
      if (link) { e.preventDefault(); if (/^https?:/.test(link.href)) ui.browser(link.href); return; }
      const pre = t.closest(".code")?.querySelector("code");
      const act = t.closest<HTMLElement>("[data-m]")?.dataset.m;
      if (act === "copy-code" && pre) { navigator.clipboard.writeText(pre.textContent ?? ""); t.textContent = "Copied"; }
      if (act === "preview" && pre) ui.preview(pre.textContent ?? "");
      const msg = this.chat.messages[+(t.closest<HTMLElement>("[data-n]")?.dataset.n ?? -1)];
      if (act === "copy" && msg) navigator.clipboard.writeText(msg.text);
      if (act === "retry" && msg) this.retry(msg);
    });
    contexts.set(this.log, (t) => this.menu(t));
    hoverCards(this.log, (url) => ui.browser(url));
    chipCards(this.log);
    void loadSkills().then(() => this.draw());
    views.add(this);
    this.draw();
    this.refreshBranch();
  }

  destroy() { views.delete(this); this.el.remove(); }
  focus() { this.input.focus(); }

  folderItems(): Item[] {
    const known = [...new Set(Object.values(nodes).flatMap(foldersOf))].slice(0, 20);
    const set = (cwd: string) => { this.chat.cwd = cwd; this.chat.sessions = {}; save(); this.status(); this.refreshBranch(); ui.refresh(); };
    return [
      ...known.map((f) => {
        const cut = Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\"));
        return { label: f.slice(cut + 1), hint: shortPath(f.slice(0, cut)), checked: f === this.chat.cwd, run: () => set(f) };
      }),
      ...(known.length ? ["-" as const] : []),
      { label: "Choose a folder…", run: async () => { const p = await pickFolder(); if (p) set(p); } },
      { label: "Open terminal here", run: () => ui.terminal(this.chat.cwd) },
    ];
  }

  menu(t: HTMLElement): Item[] {
    const msg = this.chat.messages[+(t.closest<HTMLElement>("[data-n]")?.dataset.n ?? -1)];
    const selection = getSelection()?.toString() ?? "";
    const link = t.closest("a");
    return [
      ...(link ? [{ label: "Open link in browser", run: () => ui.browser(link.href) }, { label: "Copy link", run: () => { navigator.clipboard.writeText(link.href); } }, "-" as const] : []),
      ...(selection ? [{ label: "Copy", hint: "⌘C", run: () => { navigator.clipboard.writeText(selection); } },
                       { label: "Quote in reply", run: () => { this.input.value += selection.replace(/^/gm, "> ") + "\n\n"; this.fit(); this.focus(); } }] : []),
      ...(msg ? [{ label: "Copy message", run: () => { navigator.clipboard.writeText(msg.text); } }] : []),
      ...(msg?.role === "user" ? [{ label: "Edit and resend", run: () => { this.input.value = msg.text; this.fit(); this.focus(); } }] : []),
      ...(msg?.role === "assistant" || msg?.role === "error" ? [{ label: "Retry", disabled: running.has(this.chat.id), run: () => this.retry(msg) }] : []),
    ];
  }

  retry(msg: Msg) {
    if (running.has(this.chat.id)) return;
    const before = this.chat.messages.slice(0, this.chat.messages.indexOf(msg)).reverse().find((m) => m.role === "user");
    if (before) turn(this.chat, before.text);
  }

  async refreshBranch() {
    this.branch = await git(this.chat.cwd, "rev-parse", "--abbrev-ref", "HEAD").then((s) => s.trim()).catch(() => "");
    this.status();
  }

  fit() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 220) + "px";
    this.el.querySelector(".composer")!.classList.toggle("shell", this.input.value.startsWith("!"));
    this.status();
  }

  mic() {
    const note = this.el.querySelector<HTMLElement>(".heard")!;
    let timer = 0;
    return dictate(this.el.querySelector<HTMLElement>(".mic")!, (text) => {
      const at = this.input.selectionStart, before = this.input.value.slice(0, at);
      this.input.setRangeText((before && !/\s$/.test(before) ? " " : "") + text, at, this.input.selectionEnd, "end");
      this.fit();
      this.focus();
    }, (s) => {
      clearTimeout(timer);
      note.textContent = s;
      note.hidden = !s;
      if (/^(Didn|Ready)/.test(s)) timer = window.setTimeout(() => (note.hidden = true), 4000);
    });
  }

  async addFiles(list?: FileList | null) {
    for (const f of Array.from(list ?? [])) {
      if (!IMAGE.test(f.type) || f.size > 8_000_000) continue;
      const url = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.readAsDataURL(f); });
      const data = url.split(",")[1];
      const path = await invoke<string>("save_image", { data, ext: f.type.split("/")[1] });
      this.files.push({ path, data, mime: f.type });
    }
    this.chips();
  }

  chips() {
    const box = this.el.querySelector<HTMLElement>(".chips")!;
    box.innerHTML = this.files.map((f, i) => `<figure><img src="data:${f.mime};base64,${f.data}"><button data-i="${i}">${I.close}</button></figure>`).join("");
    box.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.addEventListener("click", () => { this.files.splice(+b.dataset.i!, 1); this.chips(); }));
    this.status();
  }

  html(): string {
    const out: string[] = [];
    let tools: string[] = [];
    const flush = () => {
      if (tools.length && state.settings.showTools) {
        out.push(`<details class="tools"><summary>${tools.length === 1 ? esc(tools[0]) : `Used ${tools.length} tools`}</summary>${tools.map((t) => `<div>${esc(t)}</div>`).join("")}</details>`);
      }
      tools = [];
    };
    this.chat.messages.forEach((m, n) => {
      if (m.role === "tool") return tools.push(m.text);
      flush();
      if (m.role === "user") {
        out.push(`<div class="msg user" data-n="${n}">${(m.images ?? []).map((u) => `<img src="${esc(u)}">`).join("")}<div>${esc(m.text)}</div></div>`);
      } else if (m.role === "assistant") {
        const who = [PROVIDERS[m.provider ?? ""]?.label, m.model, ago(m.at)].filter(Boolean).join(" · ");
        out.push(`<div class="msg ai" data-n="${n}">${render(m.text)}<div class="actions"><button class="icon" data-m="copy" title="Copy">${I.copy}</button>
          <button class="icon" data-m="retry" title="Retry">${I.retry}</button><span>${esc(who)}</span></div></div>`);
      } else if (m.role === "shell") out.push(`<pre class="msg shell" data-n="${n}">${esc(m.text)}</pre>`);
      else out.push(`<div class="msg ${m.role}" data-n="${n}">${esc(m.text)}</div>`);
    });
    flush();
    return out.join("");
  }

  draw() {
    const stick = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80;
    const open = Array.from(this.log.querySelectorAll("details"), (d) => d.open);
    this.el.classList.toggle("fresh", !this.chat.messages.length);
    const had = this.shown, now = this.chat.messages.length;
    this.shown = now;
    this.log.innerHTML = this.chat.messages.length
      ? `<div class="column">${this.html()}${running.has(this.chat.id) ? `<div class="thinking">${buddy(this.chat.provider)}<span>${esc(running.get(this.chat.id)!.phase ?? "Working")}…</span></div>` : ""}</div>` : "";
    this.log.querySelectorAll("details").forEach((d, i) => (d.open = !!open[i]));
    this.log.querySelectorAll("pre > code.language-chart").forEach((code) => {
      const drawn = chart(code.textContent ?? "");
      if (drawn) code.parentElement!.replaceWith(drawn);
    });
    this.log.querySelectorAll<HTMLImageElement>(".msg.ai img").forEach((img) => {
      if (!img.dataset.src) return void img.addEventListener("error", () => img.remove()); // models sometimes invent addresses
      const b = document.createElement("button");
      b.className = "held";
      b.dataset.src = img.dataset.src;
      b.dataset.alt = img.alt;
      b.textContent = `Show picture from ${new URL(img.dataset.src).hostname}`;
      img.replaceWith(b);
    });
    this.log.querySelectorAll<HTMLElement>(".msg.ai, .msg.user > div").forEach(chips);
    this.log.querySelectorAll<HTMLElement>(".msg.ai").forEach((msg) => {
      const list = cite(msg);
      if (!list.length) return;
      const b = document.createElement("button");
      b.className = "sourcesbtn";
      b.dataset.m = "sources";
      b.dataset.list = JSON.stringify(list);
      b.textContent = `${list.length} source${list.length === 1 ? "" : "s"}`;
      msg.querySelector(".actions span")!.before(b);
      msg.querySelector(".actions")!.classList.add("cited");
    });
    this.log.querySelectorAll("pre:not(.shell)").forEach((pre) => {
      const wrap = document.createElement("div");
      wrap.className = "code";
      const lang = /language-(\w+)/.exec(pre.querySelector("code")?.className ?? "")?.[1] ?? "";
      wrap.innerHTML = `<div class="codebar"><span>${esc(lang)}</span>${/^(html|svg)$/.test(lang) ? '<button data-m="preview">Preview</button>' : ""}<button data-m="copy-code">Copy</button></div>`;
      pre.replaceWith(wrap);
      wrap.appendChild(pre);
    });
    if (had >= 0 && now > had) this.log.querySelectorAll<HTMLElement>("[data-n]").forEach((m) => { if (+m.dataset.n! >= had) m.classList.add("arrive"); });
    // a picture that opens a list item stands in for the bullet
    this.log.querySelectorAll(".msg.ai li").forEach((li) => {
      const first = li.querySelector(":scope > img:first-child, :scope > p:first-child > img:first-child");
      if (first && !first.previousSibling?.textContent?.trim()) li.classList.add("pictured");
    });
    if (stick) this.log.scrollTop = this.log.scrollHeight;
    this.status();
  }

  /** Redraw at most once a frame while text streams in. */
  later() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.draw(); });
  }

  status() {
    const c = this.chat, p = PROVIDERS[c.provider];
    const q = (s: string) => this.el.querySelector<HTMLElement>(s)!;
    q(".model").innerHTML = `${buddy(c.provider)}<span>${esc(modelName(c.provider, c.model))}</span>`;
    q(".model").classList.toggle("spent", !!exhausted(c.provider));
    q(".model").title = `${p?.label ?? c.provider} — change model`;
    q(".effort").textContent = cap(c.effort);
    q(".effort").hidden = !effortsFor(c.provider, c.model).length;
    // the box wears the thinking level, and the visitor is whoever you're talking to
    q(".composer").dataset.effort = effortsFor(c.provider, c.model).length ? c.effort : "";
    const pet = q(".cat");
    if (pet.dataset.who !== c.provider) { pet.dataset.who = c.provider; pet.firstElementChild!.innerHTML = walkerFrames(c.provider); }
    q(".yolo").innerHTML = `${I.shield}<span>${state.settings.yolo ? "Bypass" : "Ask first"}</span>`;
    q(".yolo").title = state.settings.yolo ? "Runs commands and edits without asking" : "May edit files in this folder only";
    q(".yolo").classList.toggle("on", state.settings.yolo);
    const code = state.settings.mode === "code";
    q(".folder").innerHTML = `${I.folder} ${esc(c.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "/")}`;
    q(".folder").title = c.cwd;
    const fresh = !c.messages.length, hour = new Date().getHours();
    q(".folder").hidden = !code || fresh; // the headline already names it
    q(".hero h1").innerHTML = code
      ? `Start a chat in <button data-a="folder" title="${esc(c.cwd)}">${I.folder}${esc(c.cwd === env.home ? "home" : c.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "/")}</button>`
      : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    this.input.placeholder = running.has(c.id) ? "Type to answer a running command…" : fresh ? (code ? "What do you want to build?" : "How can I help?") : "Reply, or !command to run it in your shell";
    q(".branch").hidden = !code || !this.branch;
    q(".branch").innerHTML = `${I.branch} ${esc(this.branch)}`;
    const busy = running.has(c.id) && !this.input.value;
    q(".send").innerHTML = busy ? I.stop : I.send;
    q(".send").classList.toggle("idle", !busy && !this.input.value.trim() && !this.files.length);
    const meter: string[] = [];
    for (const { label, used } of windows(c.provider)) {
      meter.push(`<span title="${label}: ${Math.round((1 - used) * 100)}% left">${label}<b><u style="width:${(1 - used) * 100}%"></u></b></span>`);
    }
    q(".meter").innerHTML = meter.join("");
  }

  async send() {
    const text = this.input.value.trim();
    const run = running.get(this.chat.id);
    if (run) {
      if (run.input) { run.input(this.input.value + "\n"); this.input.value = ""; this.fit(); }
      return;
    }
    if (!text && !this.files.length) return;
    this.input.value = "";
    this.fit();
    if (text.startsWith("!")) shell(this.chat, text.slice(1).trim());
    else {
      const files = this.files;
      this.files = [];
      this.chips();
      turn(this.chat, text || "Describe the attached image.", files);
    }
  }
}

const changed = (chat: Chat) => views.forEach((v) => v.chat.id === chat.id && v.later());

function finish(chat: Chat) {
  running.delete(chat.id);
  chat.updated = Date.now();
  save();
  changed(chat);
  views.forEach((v) => v.chat.id === chat.id && v.refreshBranch());
  ui.refresh();
}

/** `!command`: runs in the chat's folder; while it runs, what you type goes to it. */
function shell(chat: Chat, command: string) {
  if (!command) return;
  if (command === "cd" || command.startsWith("cd ")) {
    const to = command.slice(2).trim() || "~";
    chat.cwd = to.startsWith("~") ? env.home + to.slice(1) : /^([/\\]|[A-Za-z]:)/.test(to) ? to : `${chat.cwd}/${to}`;
    chat.messages.push({ role: "note", text: `folder → ${chat.cwd}` });
    finish(chat);
    return;
  }
  const id = uid();
  const msg: Msg = { role: "shell", text: `$ ${command}\n` };
  chat.messages.push(msg);
  if (chat.title === "New chat") chat.title = command.slice(0, 40);
  const add = (s: string) => {
    msg.text = (msg.text + s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n/g, "\n").replace(/[^\n]*\r(?!\n)/g, "")).slice(-60_000);
    changed(chat);
  };
  onProc(id, (e) => {
    if (e.kind === "exit") { if (e.data !== "0") add(`\n[exit ${e.data}]`); finish(chat); }
    else add(e.data);
  });
  running.set(chat.id, { label: `$ ${command}`, since: Date.now(), stop: () => invoke("proc_kill", { id }), input: (t) => { add(t); invoke("proc_stdin", { id, data: t }); } });
  changed(chat);
  ui.refresh();
  invoke("shell_start", { id, command, cwd: chat.cwd }).catch((e) => { add(String(e)); finish(chat); });
}

/** Earlier turns, for a provider that has no session of its own for this chat. */
function transcript(chat: Chat, prompt: string): string {
  const past: string[] = [];
  let size = 0;
  for (const m of [...chat.messages].reverse()) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const line = `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`;
    if ((size += line.length) > 14_000) break;
    past.unshift(line);
  }
  return past.length ? `[Earlier conversation, possibly with a different assistant — continue it]\n${past.join("\n\n")}\n\n[New message]\nUser: ${prompt}` : prompt;
}

function announce(chat: Chat, what: string) {
  if (!document.hasFocus()) { if (state.settings.notify) invoke("notify", { title: what, body: chat.title }); return; }
  if (!state.settings.toasts || ui.active() === chat.id) return;
  const note = document.createElement("button");
  note.className = "toast";
  note.textContent = `${what}: ${chat.title}`;
  note.addEventListener("click", () => { note.remove(); ui.show(chat); });
  document.body.appendChild(note);
  setTimeout(() => note.remove(), 6000);
}

export async function turn(chat: Chat, prompt: string, images: Turn["images"] = []) {
  const provider = PROVIDERS[chat.provider];
  if (!provider || !installed().includes(provider)) {
    chat.messages.push({ role: "error", text: `${provider?.label ?? chat.provider} isn't installed — pick another model.` });
    return finish(chat);
  }
  const key = provider.key;
  const session = provider.resumes ? chat.sessions[key] ?? "" : "";
  const send = session ? prompt : transcript(chat, prompt);
  const first = !chat.messages.some((m) => m.role === "assistant");
  if (chat.title === "New chat") chat.title = quickTitle(prompt);
  chat.messages.push({ role: "user", text: prompt, images: images.map((i) => `data:${i.mime};base64,${i.data}`) });
  let stopped = false, stop = () => {};
  const run: Running = { label: chat.title, since: Date.now(), phase: "Thinking", stop: () => { stopped = true; stop(); } };
  running.set(chat.id, run);
  changed(chat);
  ui.refresh();

  let reply: Msg | null = null, answer = "";
  const emit = (e: Ev) => {
    if (e.kind === "session") chat.sessions[key] = e.id;
    else if (e.kind === "phase") run.phase = e.text;
    else if (e.kind === "text") {
      run.phase = "Writing";
      if (!reply) chat.messages.push((reply = { role: "assistant", text: "", provider: key, model: chat.model, at: Date.now() }));
      reply.text += e.text;
      answer += e.text;
    } else if (e.kind === "tool") { run.phase = /search|fetch/i.test(e.text.split(":")[0]) ? "Searching the web" : `Running ${e.text.split(":")[0]}`; reply = null; chat.messages.push({ role: "tool", text: e.text }); }
    else if (e.kind === "limits") Object.assign(state.limits, e.windows);
    else if (e.kind === "usage") { chat.tokens = e.input + e.output; chat.cost = (chat.cost ?? 0) + (e.cost ?? 0); }
    else {
      reply = null;
      chat.messages.push({ role: "error", text: e.text });
      const id = `${key}/${chat.model}`;
      if (chat.model && /usage credits|insufficient (credits|balance|quota)/i.test(e.text) && !state.settings.paid.includes(id)) state.settings.paid.push(id);
    }
    changed(chat);
  };

  try {
    let model = chat.model;
    if (!model && (provider.local || key === "qwen")) model = (await provider.models(state.settings))[0]?.[0] ?? "";
    const memory = session ? "" : await briefing(chat);
    if (!stopped) {
      const proc = provider.run({ prompt: send, model, effort: chat.effort, session, cwd: chat.cwd, yolo: state.settings.yolo, guide: GUIDE,
                                 memory, images, urls: state.settings }, emit);
      stop = proc.stop;
      await proc.done;
      if (key === "codex") await refreshUsage();
    }
    state.recent = [[key, chat.model] as [string, string], ...state.recent.filter(([p, m]) => p !== key || m !== chat.model)].slice(0, 6);
  } catch (e) { emit({ kind: "error", text: String(e) }); }
  if (stopped) chat.messages.push({ role: "note", text: "stopped" });
  if (answer) {
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    invoke("chat_log", { id: chat.id, text: `## ${stamp} · user\n${prompt}\n\n## ${stamp} · assistant (${key})\n${answer.trim()}\n\n` });
  }
  if (!chatById(chat.id)) { running.delete(chat.id); return; }
  finish(chat);
  if (!stopped) announce(chat, answer ? "Reply ready" : "Stopped with an error");
  if (first && answer && state.settings.autoName && chat.named !== "user") modelTitle(chat);
}
