// One chat inside a pane: transcript and composer.
import { invoke, onProc, uid } from "./api";
import { esc, render } from "./md";
import { focusPane, makePane, openBrowser, openPreview, Pane } from "./panes";
import { EFFORTS, Ev, PROVIDERS, Turn } from "./providers";
import { briefing, Chat, chatById, env, installed, Msg, save, state } from "./state";

type Running = { stop(): void; input?(text: string): void };
const running = new Map<string, Running>();
const views = new Set<ChatView>();
export let onChatsChanged = () => {};
export const setOnChatsChanged = (fn: () => void) => (onChatsChanged = fn);
export let pickModel: (chat: Chat) => void = () => {};
export const setPickModel = (fn: (chat: Chat) => void) => (pickModel = fn);
export const isRunning = (id: string) => running.has(id);
export const redraw = (chatId: string) => views.forEach((v) => v.chat.id === chatId && v.draw());

const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;

export function openChat(chat: Chat, into?: Pane | null) {
  const p = into ?? makePane("chat", chat.title);
  if (!p) return;
  if (into) into.close();
  new ChatView(p, chat);
  focusPane(p);
}

class ChatView {
  log: HTMLElement; input: HTMLTextAreaElement; files: Turn["images"] = []; queued = false;

  constructor(public pane: Pane, public chat: Chat) {
    pane.chat = chat.id;
    pane.body.innerHTML = `<div class="log"></div><div class="composer"><div class="chips"></div>
      <textarea rows="1" placeholder="Ask anything   ·   !command runs in your shell"></textarea>
      <div class="row"><button data-a="attach" title="Attach images">＋</button><button data-a="model" class="model"></button>
      <select class="effort" title="Reasoning effort"><option value="">effort: default</option>${EFFORTS.map((e) => `<option>${e}</option>`).join("")}</select>
      <button data-a="yolo" class="yolo" title="Skip permission prompts and sandbox">YOLO</button>
      <span class="meter"></span><button data-a="send" class="send">↑</button></div>
      <input type="file" accept="image/*" multiple hidden /></div>`;
    this.log = pane.body.querySelector(".log")!;
    this.input = pane.body.querySelector("textarea")!;
    const picker = pane.body.querySelector<HTMLInputElement>("input[type=file]")!;
    this.input.addEventListener("input", () => this.fit());
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
      if (e.key === "Escape") running.get(this.chat.id)?.stop();
    });
    this.input.addEventListener("paste", (e) => this.addFiles(e.clipboardData?.files));
    pane.el.addEventListener("dragover", this.dragover);
    pane.el.addEventListener("drop", this.drop);
    picker.addEventListener("change", () => { this.addFiles(picker.files); picker.value = ""; });
    pane.body.querySelector("select")!.addEventListener("change", (e) => { this.chat.effort = (e.target as HTMLSelectElement).value; save(); });
    pane.body.querySelector(".composer")!.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
      if (a === "attach") picker.click();
      if (a === "model") pickModel(this.chat);
      if (a === "yolo") { state.settings.yolo = !state.settings.yolo; save(); views.forEach((v) => v.status()); }
      if (a === "send") running.has(this.chat.id) && !this.input.value ? running.get(this.chat.id)!.stop() : this.send();
    });
    this.log.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const link = t.closest("a");
      if (link) { e.preventDefault(); if (/^https?:/.test(link.href)) openBrowser(link.href); return; }
      const pre = t.closest(".code")?.querySelector("code");
      if (t.dataset.a === "copy" && pre) { navigator.clipboard.writeText(pre.textContent ?? ""); t.textContent = "Copied"; }
      if (t.dataset.a === "preview" && pre) openPreview(pre.textContent ?? "");
    });
    views.add(this);
    pane.close = () => {
      views.delete(this);
      pane.el.removeEventListener("dragover", this.dragover);
      pane.el.removeEventListener("drop", this.drop);
      pane.close = () => {};
    };
    pane.focus = () => this.input.focus();
    this.draw();
    this.input.focus();
  }

  dragover = (e: DragEvent) => e.preventDefault();
  drop = (e: DragEvent) => { e.preventDefault(); this.addFiles(e.dataTransfer?.files); };

  fit() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 220) + "px";
    this.pane.body.querySelector(".composer")!.classList.toggle("shell", this.input.value.startsWith("!"));
    this.status();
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
    const box = this.pane.body.querySelector<HTMLElement>(".chips")!;
    box.innerHTML = this.files.map((f, i) => `<figure><img src="data:${f.mime};base64,${f.data}"><button data-i="${i}">✕</button></figure>`).join("");
    box.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.addEventListener("click", () => { this.files.splice(+b.dataset.i!, 1); this.chips(); }));
  }

  html(m: Msg): string {
    if (m.role === "user") {
      const imgs = (m.images ?? []).map((u) => `<img src="${esc(u)}">`).join("");
      return `<div class="msg user">${imgs}<div>${esc(m.text)}</div></div>`;
    }
    if (m.role === "assistant") {
      const p = PROVIDERS[m.provider ?? ""];
      return `<div class="msg ai"><div class="who" style="color:${p?.color ?? "inherit"}">${esc(p?.label ?? "Assistant")}</div>${render(m.text)}</div>`;
    }
    if (m.role === "shell") return `<pre class="msg shell">${esc(m.text)}</pre>`;
    return `<div class="msg ${m.role}">${m.role === "tool" ? "⚙ " : ""}${esc(m.text)}</div>`;
  }

  draw() {
    const stick = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80;
    this.log.innerHTML = this.chat.messages.length
      ? this.chat.messages.map((m) => this.html(m)).join("") + (running.has(this.chat.id) ? '<div class="thinking"><i></i><i></i><i></i></div>' : "")
      : `<div class="empty"><h1>What are we building?</h1><p>${esc(this.chat.cwd.replace(env.home, "~"))}</p></div>`;
    this.log.querySelectorAll("pre:not(.shell)").forEach((pre) => {
      const wrap = document.createElement("div");
      wrap.className = "code";
      const lang = /language-(\w+)/.exec(pre.querySelector("code")?.className ?? "")?.[1] ?? "";
      const bar = `<div class="codebar"><span>${esc(lang)}</span>${/^(html|svg)$/.test(lang) ? '<button data-a="preview">Preview</button>' : ""}<button data-a="copy">Copy</button></div>`;
      pre.replaceWith(wrap);
      wrap.innerHTML = bar;
      wrap.appendChild(pre);
    });
    if (stick) this.log.scrollTop = this.log.scrollHeight;
    this.pane.title.textContent = this.chat.title;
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
    const q = (s: string) => this.pane.body.querySelector<HTMLElement>(s)!;
    q(".model").innerHTML = `<i style="background:${p?.color}"></i>${esc(p?.label ?? c.provider)}${c.model ? " · " + esc(c.model) : ""} ▾`;
    (q(".effort") as unknown as HTMLSelectElement).value = c.effort;
    q(".yolo").classList.toggle("on", state.settings.yolo);
    q(".send").textContent = running.has(c.id) && !this.input.value ? "■" : "↑";
    const meter: string[] = [];
    if (c.provider === "claude") {
      for (const [k, label] of [["five_hour", "session"], ["seven_day", "week"]] as const) {
        const w = state.limits[k];
        if (!w) continue;
        const used = w.resetsAt && w.resetsAt < Date.now() / 1000 ? 0 : (w.utilization ?? 0) > 1 ? w.utilization! / 100 : w.utilization ?? 0;
        meter.push(`<span title="${label}: ${Math.round((1 - used) * 100)}% left">${label}<b><u style="width:${Math.max(0, 1 - used) * 100}%"></u></b></span>`);
      }
    }
    if (c.tokens) meter.push(`<span>${c.tokens.toLocaleString()} tok</span>`);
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

const changed = (chat: Chat) => { views.forEach((v) => v.chat.id === chat.id && v.later()); };

function finish(chat: Chat) {
  running.delete(chat.id);
  chat.updated = Date.now();
  save();
  changed(chat);
  onChatsChanged();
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
  const add = (s: string) => {
    msg.text = (msg.text + s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n/g, "\n").replace(/[^\n]*\r(?!\n)/g, "")).slice(-60_000);
    changed(chat);
  };
  onProc(id, (e) => {
    if (e.kind === "exit") { if (e.data !== "0") add(`\n[exit ${e.data}]`); finish(chat); }
    else add(e.data);
  });
  running.set(chat.id, { stop: () => invoke("proc_kill", { id }), input: (t) => { add(t); invoke("proc_stdin", { id, data: t }); } });
  changed(chat);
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

export async function turn(chat: Chat, prompt: string, images: Turn["images"] = []) {
  const provider = PROVIDERS[chat.provider];
  if (!provider || !installed().includes(provider)) {
    chat.messages.push({ role: "error", text: `${provider?.label ?? chat.provider} isn't installed — pick another model.` });
    return finish(chat);
  }
  const key = provider.key;
  const session = provider.resumes ? chat.sessions[key] ?? "" : "";
  const send = session ? prompt : transcript(chat, prompt);
  if (chat.title === "New chat") chat.title = prompt.slice(0, 40);
  chat.messages.push({ role: "user", text: prompt, images: images.map((i) => `data:${i.mime};base64,${i.data}`) });
  let stopped = false, stop = () => {};
  running.set(chat.id, { stop: () => { stopped = true; stop(); } });
  changed(chat);
  onChatsChanged();

  let reply: Msg | null = null, answer = "";
  const emit = (e: Ev) => {
    if (e.kind === "session") chat.sessions[key] = e.id;
    else if (e.kind === "text") {
      if (!reply) chat.messages.push((reply = { role: "assistant", text: "", provider: key }));
      reply.text += e.text;
      answer += e.text;
    } else if (e.kind === "tool") { reply = null; chat.messages.push({ role: "tool", text: e.text }); }
    else if (e.kind === "limits") Object.assign(state.limits, e.windows);
    else if (e.kind === "usage") { chat.tokens = e.input + e.output; chat.cost = (chat.cost ?? 0) + (e.cost ?? 0); }
    else { reply = null; chat.messages.push({ role: "error", text: e.text }); }
    changed(chat);
  };

  try {
    let model = chat.model;
    if (!model && (provider.local || key === "qwen")) model = (await provider.models(state.settings))[0]?.[0] ?? "";
    const memory = session ? "" : await briefing(chat);
    if (!stopped) {
      const run = provider.run({ prompt: send, model, effort: chat.effort, session, cwd: chat.cwd, yolo: state.settings.yolo,
                                 memory, images, urls: state.settings }, emit);
      stop = run.stop;
      await run.done;
    }
    state.recent = [[key, chat.model] as [string, string], ...state.recent.filter(([p, m]) => p !== key || m !== chat.model)].slice(0, 6);
  } catch (e) { emit({ kind: "error", text: String(e) }); }
  if (stopped) chat.messages.push({ role: "note", text: "stopped" });
  if (answer) {
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    invoke("chat_log", { id: chat.id, text: `## ${stamp} · user\n${prompt}\n\n## ${stamp} · assistant (${key})\n${answer.trim()}\n\n` });
  }
  if (chatById(chat.id)) finish(chat); else running.delete(chat.id);
}
