// A chat: transcript and composer. Used by the main column and by side chats.
import { mayDrift, split } from "./split";
import { ask, drawApproval, granted, withdraw } from "./approvals";
import { pickFolder } from "./projects";
import { invoke, onProc, uid } from "./api";
import { I } from "./icons";
import { blocks, esc, render } from "./md";
import { extract } from "./extract";
import { contexts, Item, menuAt } from "./menu";
import { decorate, Actions } from "./blocks";
import { finder, lightbox, minimap } from "./find";
import { pieces, widget } from "./widget";
import { group, working } from "./worklog";
import { dictate } from "./voice";
import { chipCards, chips } from "./chips";
import { attach, blocked, command, expand, paint, prepare } from "./mention";
import { logo } from "./logo";
import { cite, hoverCards, Source } from "./sources";
import { Ev, PLANS, PROVIDERS, Turn } from "./providers";
import { buddy, walker, walkerFrames } from "./buddies";
import { Act, strip } from "./strip";
import { cap, effortsFor, fullName, loadCatalog, modelName } from "./picker";
import { asset } from "./asset";
import { giftsHtml } from "./gifts";
import { changesCard, fillDiff, parsePatch, shelve } from "./diff";
import { fillPictures, picture, shelveImages } from "./pictures";
import { documentCards, madeCard } from "./made";
import { lasted, replies, summary } from "./turns";
import { exhausted, refreshCodex, until, windows } from "./usage";
import { Doc, enqueue, Queued, queueOf, take, waiting } from "./queue";
import { briefing, Chat, chatById, env, foldersOf, installed, Msg, nodes, save, shortPath, state, ui } from "./state";
import { Host } from "./agent";
import { isSpent, markSpent, moveTo, successor } from "./handoff";
import { isLimit } from "./limits";
import { updateMemory } from "./memory";
import { confirmBox } from "./menu";
import { modelTitle, quickTitle } from "./titles";

type Running = { stop(): void; input?(text: string): void; label: string; since: number; phase?: string };
export const running = new Map<string, Running>();
const views = new Set<ChatView>();
export const redraw = (chatId?: string) => views.forEach((v) => (!chatId || v.chat.id === chatId) && v.draw());

/** Rewrites an element only when what it should hold changes: replacing an icon mid-click loses the click. */
const holds = new WeakMap<Element, string>();
const put = (el: Element, html: string) => { if (holds.get(el) !== html) { holds.set(el, html); el.innerHTML = html; } };

/** Files attached but not sent, by chat. Text is kept with the chat itself, so it survives a restart. */
const drafts = new Map<string, { files: Turn["images"]; docs: Doc[] }>();

const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;
/** More text than this would blow the model's window, so the rest is cut off. */
const DOC_LIMIT = 300_000, FILE_LIMIT = 25_000_000;

export async function git(cwd: string, ...args: string[]): Promise<string> {
  // a repository's own config must not be able to run programs just because we looked at it
  return invoke<string>("proc_capture", { bin: "git", args: ["-C", cwd, "-c", "core.fsmonitor=false", ...args] });
}

/** What this app can draw, told to every assistant. */
const GUIDE = [
  "You are answering inside Harnesser, a desktop app that renders Markdown, LaTeX ($inline$ and $$display$$), native charts, maps and small interactive widgets.",
  "For a graph or chart, do not generate image files. Write a fenced block tagged chart containing only JSON:",
  '{"type":"line", "bar" or "scatter","title":"...","xLabel":"...","yLabel":"... (unit)","x":[labels or numbers],"series":[{"name":"...","data":[numbers, one per x],"labels":["name of a notable point or empty"]}],"log":false,"trend":false,"source":"where the data is from"}',
  "For work with three or more steps, keep a task list with your todo or task-list tool and update it as each step finishes.",
  "At most 4 series and one shared y axis. Always name both axes. Use log for values spanning many orders of magnitude, trend for a fitted line, and label only a few notable points.",
  "If you have a web search tool, use it straight away for anything that may have changed or that you can't know from memory: news, today's events, prices, weather, scores, opening hours, releases, people and places. Never answer that you lack real-time access, and don't ask whether to search. For local news, search in the local language too.",
  "Show things instead of only describing them, without being asked: a map for places, a chart for numbers, a table for comparisons, a diagram for how something works, a widget for something to try or keep using (a timer, converter, calculator, checklist, quiz, timeline, forecast card). Skip it when a sentence answers the question.",
  "For a map, write a fenced block tagged map containing only JSON: " +
  '{"title":"...","markers":[{"lat":55.23,"lon":25.42,"name":"...","note":"short"}],"zoom":13,"route":false}. ' +
  "Add one whenever the answer is about where something is, places to go, or a trip. zoom is optional (leave it out to fit every marker); route joins the markers in order with straight lines. Use only coordinates you are confident of or have looked up.",
  "When you use facts from the web, cite each one right after its sentence as a Markdown link [Site name](https://...), using only addresses you actually opened or found.",
  "A port already in use is not proof that this project is running: check which folder that process was started from, and if it is another one, start this project on a free port.",
  "A command that takes minutes is fine: run it in the foreground with a long timeout and wait for it. Anything left in the background stops when your reply ends.",
  "To show a website or an .html file, run `open <address or file>`: it opens in Harnesser's own browser. Never start another browser.",
  "Diagrams: a ```mermaid block is drawn as one.",
  "Harnesser shows files itself: spreadsheets (xlsx, csv), documents (docx, pdf, md), slides (pptx), notebooks, pictures and media. When you make one, name its path in backticks; `open <file>` shows it at once.",
  "A self-contained React component (.jsx or .tsx file, default export; react, recharts, lucide-react and Tailwind only) or an .html or .svg file is run and shown, like an artifact.",
  "When something is clearer to use than to read (a calculator, a simulation, an interactive picture), write a ```widget block: one self-contained HTML fragment with its own <style> and <script>. It runs in place, with no network and no outside files; keep it under 600px tall and use the colours var(--text), var(--dim), var(--card), var(--line2), var(--accent).",
  "To illustrate, you may embed ![description](https://upload.wikimedia.org/...) images, only with addresses you actually found.",
].join("\n");

export function ago(at?: number): string {
  if (!at) return "";
  const s = (Date.now() - at) / 1000;
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(at).toLocaleDateString();
}

type Part = { key: string; sig: string; build(): HTMLElement; parts?: Part[]; after?(el: HTMLElement): void };

const node = (html: string) => {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};

const made = new WeakMap<Element, { key: string; sig: string }>();
/** Brings an element's children in line with `parts`, touching only what changed. */
function sync(box: HTMLElement, parts: Part[]) {
  const old = new Map<string, HTMLElement>();
  for (const el of Array.from(box.children) as HTMLElement[]) {
    const was = made.get(el);
    if (was) old.set(was.key, el);
  }
  const keep = new Set(parts.map((p) => p.key));
  // gone ones leave first, so what stays never has to move (moving a frame reloads it)
  old.forEach((el, key) => { if (!keep.has(key)) el.remove(); });
  parts.forEach((p, at) => {
    let el = old.get(p.key);
    if (!el || made.get(el)!.sig !== p.sig) {
      const fresh = p.build();
      el?.replaceWith(fresh);
      el = fresh;
      made.set(el, { key: p.key, sig: p.sig });
    }
    if (box.children[at] !== el) box.insertBefore(el, box.children[at] ?? null);
    if (p.parts) sync(el, p.parts);
    p.after?.(el);
  });
}

export class ChatView {
  opened = new Set<string>(); // rows, folds and long messages the reader has unfolded
  column = document.createElement("div"); tick = 0; search!: ReturnType<typeof finder>;
  log!: HTMLElement; input!: HTMLTextAreaElement; mentions!: ReturnType<typeof attach>; files: Turn["images"] = []; docs: Doc[] = []; queued = false; stuck = true; landed = false; shown = -1;
  get attached() { return this.files.length + this.docs.length; }
  strip = strip((act, anchor) => void this.act(act, anchor));
  el = document.createElement("div");

  constructor(public chat: Chat) {
    this.el.className = "chat";
    this.el.innerHTML = `<div class="stage"><div class="log"></div><nav class="minimap" hidden></nav></div>
      <div class="hero"><div class="mark"><img src="${asset("mark.png")}" alt=""></div><h1></h1>${giftsHtml()}</div>
      <div class="dock"><button class="jump" title="Scroll to the bottom" hidden>${I.down}</button><div class="todos" hidden></div><div class="queue" hidden></div><div class="approval" hidden></div><div class="composer">${walker()}<div class="heard" hidden></div><div class="chips"></div>
        <div class="typing"><div class="mirror" aria-hidden="true"></div><textarea rows="1"></textarea></div><div class="warn" hidden></div>
        <div class="row status">
          <button class="icon" data-a="attach" title="Add images or files, or turn memory off">${I.plus}</button>
          <button data-a="folder" class="folder"></button>
          <button data-a="yolo" class="yolo"></button><span class="grow"></span>
          <span class="context" hidden></span>
          <button data-a="memory" class="nomemory" title="This chat neither reads nor adds to memory" hidden>Memory off</button><button class="meter" data-a="limits"></button><button data-a="model" class="model"></button>
          <button class="icon mic" data-a="mic" title="Dictate (⌘⇧D)">${I.mic}</button><button class="send" data-a="send" title="Send"></button>
        </div></div></div>
      <input type="file" multiple hidden />`;
    this.log = this.el.querySelector(".log")!;
    this.el.querySelector(".composer")!.before(this.strip.el);
    this.column.className = "column";
    this.search = finder(this.log);
    this.input = this.el.querySelector("textarea")!;
    const picker = this.el.querySelector<HTMLInputElement>("input[type=file]")!;
    this.log.addEventListener("scroll", () => { this.stuck = this.below() < 80; this.jump(); }, { passive: true });
    // the composer growing shrinks the log: whoever was at the bottom stays there
    new ResizeObserver(() => { if (!this.landed) this.land(); else if (this.stuck) this.log.scrollTop = this.log.scrollHeight; this.jump(); }).observe(this.log);
    // a picture arriving late makes the chat taller
    this.log.addEventListener("load", () => { if (this.stuck) this.log.scrollTop = this.log.scrollHeight; }, true);
    this.el.querySelector(".jump")!.addEventListener("click", () => this.log.scrollTo({ top: this.log.scrollHeight, behavior: "smooth" }));
    this.el.querySelector(".todos")!.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest("header")) return;
      state.settings.folded.todos = !state.settings.folded.todos;
      save();
      redraw();
    });
    this.el.querySelector(".queue")!.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-q]");
      if (!b) return;
      const act = b.dataset.q, i = +(b.dataset.i ?? 0), id = this.chat.id;
      if (act === "drop") take(id, i);
      if (act === "edit") {
        const item = take(id, i)!;
        this.input.value = item.text;
        this.files.push(...item.files);
        this.docs.push(...(item.docs ?? []));
        this.chips();
        this.fit();
        this.focus();
      }
      if (act === "now") sendNow(this.chat, i);
      redraw(id);
    });
    this.input.addEventListener("input", () => this.fit());
    this.mentions = attach(this.input, () => this.chat);
    this.input.addEventListener("keydown", (e) => {
      if (this.mentions.key(e)) return;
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
      if (a === "attach") menuAt(b!, [{ label: "Add images or files…", run: () => picker.click() },
        { label: "Memory", checked: state.settings.memory && !this.chat.noMemory, disabled: !state.settings.memory, run: () => this.toggleMemory() }]);
      if (a === "memory") this.toggleMemory();
      if (a === "limits") dispatchEvent(new Event("limits"));
      if (a === "mic") void this.mic();
      if (a === "model") ui.modelPicker(this.chat, b!);
      if (a === "yolo") {
        const set = (plan: boolean, yolo = state.settings.yolo) => { this.chat.plan = plan; state.settings.yolo = yolo; save(); redraw(); };
        const plans = PLANS.has(this.chat.provider), planning = plans && !!this.chat.plan;
        menuAt(b!, [
          { label: "Ask first", hint: "Edits files here, asks for the rest", checked: !planning && !state.settings.yolo, run: () => set(false, false) },
          { label: "Plan first", hint: plans ? "Reads and proposes, changes nothing" : "Claude and Codex only", checked: planning, disabled: !plans, run: () => set(true) },
          { label: "Bypass", hint: "Never asks", checked: !planning && state.settings.yolo, run: () => set(false, true) },
        ]);
      }
      if (a === "folder") menuAt(b!, this.folderItems());
      if (a === "send") running.has(this.chat.id) && !this.input.value && !this.attached ? running.get(this.chat.id)!.stop() : this.send();
    };
    this.el.querySelector(".dock")!.addEventListener("click", controls);
    this.el.querySelector(".hero")!.addEventListener("click", controls);
    this.log.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      // our own open state: what is inside a row is only built once it is opened
      const unfold = t.closest<HTMLElement>(".step[data-k] > summary, button[data-k]");
      if (unfold) {
        e.preventDefault();
        const key = (unfold.dataset.k ?? unfold.parentElement!.dataset.k)!;
        this.opened.delete(key) || this.opened.add(key);
        return this.draw(false);
      }
      const picture = t.closest<HTMLImageElement>(".msg img");
      if (picture && !picture.closest("a")) return lightbox(picture.src, picture.alt);
      if (t.closest('[data-m="memory"]')) return ui.prefs("memory");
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
        ui.sources(JSON.parse(sources.dataset.list!) as Source[], [...msg.querySelectorAll<HTMLImageElement>("img[src]")].filter((i) => !i.closest(".map")).map((i) => ({ src: i.src, alt: i.alt })));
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
      const act = t.closest<HTMLElement>("[data-m]")?.dataset.m;
      if (act === "quote") {
        const line = this.said(t).trim().split("\n").filter(Boolean)[0]?.slice(0, 160) ?? "";
        this.input.value = `> ${line}\n\n${this.input.value}`;
        this.fit();
        this.focus();
      }
      const msg = this.chat.messages[+(t.closest<HTMLElement>("[data-n]")?.dataset.n ?? -1)];
      if (act === "copy" && msg) navigator.clipboard.writeText(this.said(t));
      if (act === "diffs") {
        const card = t.closest(".changed")!, open = !card.querySelector("details.file[open]");
        const rest = card.querySelector<HTMLDetailsElement>("details.more");
        if (rest) rest.open = open;
        card.querySelectorAll<HTMLDetailsElement>("details.file").forEach((d) => { d.open = open; this.fill(d); });
      }
      if (act === "retry" && msg) this.retry(msg);
    });
    // "toggle" doesn't bubble, so it is caught on the way down
    this.log.addEventListener("toggle", (e) => { const d = e.target as HTMLDetailsElement; if (d.matches("details.file")) this.fill(d); }, true);
    contexts.set(this.log, (t) => this.menu(t));
    this.input.value = chat.draft ?? "";
    ({ files: this.files, docs: this.docs } = drafts.get(chat.id) ?? { files: [], docs: [] });
    hoverCards(this.log, (url) => ui.browser(url));
    chipCards(this.log);
    void prepare(chat.cwd).then(() => { this.column.replaceChildren(); this.draw(); });
    views.add(this);
    this.draw();
    this.chips();
    requestAnimationFrame(() => this.fit()); // the box can only be measured once it is on screen
  }

  toggleMemory() {
    this.chat.noMemory = !this.chat.noMemory;
    this.chat.sessions = {}; // a running session has already been told, or not
    save();
    this.status();
  }

  fill(box: HTMLDetailsElement) { void fillDiff(box, this.chat.messages[+box.dataset.turn!]?.changes?.[+box.dataset.file!]); }

  destroy() { views.delete(this); clearInterval(this.tick); this.strip.stop(); this.el.remove(); }
  focus() { this.input.focus(); }

  below() { return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight; }

  /** A chat opens at the last message you sent, so its answer reads from the start. */
  land() {
    const sent = [...this.log.querySelectorAll<HTMLElement>(".msg.user")].pop();
    if (!this.log.clientHeight || !this.chat.messages.length) return;
    this.landed = true;
    this.log.scrollTop = sent ? this.log.scrollTop + sent.getBoundingClientRect().top - this.log.getBoundingClientRect().top - 24 : this.log.scrollHeight;
    this.stuck = this.below() < 80;
  }

  /** The way back down, offered once you have scrolled away from the newest message. */
  jump() {
    this.el.querySelector<HTMLElement>(".jump")!.hidden = !this.chat.messages.length || this.below() < 120;
  }

  /** Messages waiting for the current reply to end. */
  queue() {
    const box = this.el.querySelector<HTMLElement>(".queue")!, list = queueOf(this.chat.id);
    box.hidden = !list.length;
    if (box.hidden) return;
    const busy = running.has(this.chat.id), held = waiting.get(this.chat.id);
    const why = held ? `waiting for ${PROVIDERS[held].label} to reset` : busy ? "sends when this reply ends" : "paused";
    const attached = (q: Queued) => [q.files.length && `${q.files.length} image${q.files.length > 1 ? "s" : ""}`,
      q.docs?.length && `${q.docs.length} file${q.docs.length > 1 ? "s" : ""}`].filter(Boolean).join(", ");
    const html = `<header><b>Queued</b><small>${list.length} · ${esc(why)}</small></header>` + list.map((q, i) =>
      `<div><span>${esc(q.text || "Attachment")}${attached(q) ? ` <small>+${attached(q)}</small>` : ""}</span>
        <button class="icon" data-q="now" data-i="${i}" title="${busy ? "Stop the reply and send this now" : "Send now"}">${I.send}</button>
        <button class="icon" data-q="edit" data-i="${i}" title="Edit">${I.edit}</button>
        <button class="icon" data-q="drop" data-i="${i}" title="Remove">${I.close}</button></div>`).join("");
    put(box, html);
  }

  /** What the assistant has planned and how far along it is. */
  tasks() {
    const box = this.el.querySelector<HTMLElement>(".todos")!, list = this.chat.todos ?? [];
    const done = list.filter((t) => t.status === "completed").length, busy = running.has(this.chat.id);
    box.hidden = !list.length || (done === list.length && !busy);
    if (box.hidden) return;
    const now = list.find((t) => t.status === "in_progress"), folded = !!state.settings.folded.todos;
    box.classList.toggle("folded", folded);
    const html = `<header><b>Tasks</b><small>${done} of ${list.length}</small><span>${folded && now ? esc(now.active ?? now.text) : ""}</span>${I.chevron}</header>` +
      (folded ? "" : `<ul>${list.map((t) => `<li class="${t.status}${busy ? " busy" : ""}"><i>${t.status === "completed" ? I.check : ""}</i><span>${esc(t.status === "in_progress" && busy ? t.active ?? t.text : t.text)}</span></li>`).join("")}</ul>`);
    put(box, html);
  }

  folderItems(): Item[] {
    const known = [...new Set(Object.values(nodes).flatMap(foldersOf))].slice(0, 20);
    const set = (cwd: string) => { this.chat.cwd = cwd; this.chat.sessions = {}; save(); this.status(); ui.refresh(); };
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
      ...(msg ? [{ label: "Copy message", run: () => { navigator.clipboard.writeText(this.said(t)); } }] : []),
      ...(msg?.role === "user" ? [{ label: "Edit and resend", run: () => { this.input.value = msg.text; this.fit(); this.focus(); } }] : []),
      ...(msg?.role === "assistant" || msg?.role === "error" ? [{ label: "Retry", disabled: running.has(this.chat.id), run: () => this.retry(msg) }] : []),
    ];
  }

  retry(msg: Msg) {
    if (running.has(this.chat.id)) return;
    const before = this.chat.messages.slice(0, this.chat.messages.indexOf(msg)).reverse().find((m) => m.role === "user");
    if (before) turn(this.chat, before.text);
  }

  /** A button on the line above the message box. */
  async act(act: Act, anchor: Element) {
    const chat = this.chat, say = (prompt: string) => { if (!running.has(chat.id)) void turn(chat, prompt); };
    if (act === "stop") running.get(chat.id)?.stop();
    if (act === "continue") say("Continue where you left off. Check the current state of the files before redoing anything.");
    if (act === "retry") {
      const last = [...chat.messages].reverse().find((m) => m.role === "user");
      if (last) say(last.text);
    }
    if (act === "model") ui.modelPicker(chat, anchor);
    if (act === "answer") this.el.querySelector<HTMLElement>(".approval button.primary")?.focus();
    if (act === "build") { chat.plan = false; save(); say("Go ahead and build the plan."); }
  }

  fit() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 220) + "px";
    this.el.querySelector(".composer")!.classList.toggle("shell", this.input.value.startsWith("!"));
    this.mentions.draw();
    this.status();
    const draft = this.input.value || undefined;
    if (draft !== this.chat.draft) { this.chat.draft = draft; save(); }
  }

  /** A file's path, typed where the cursor is. */
  reference(path: string) {
    const short = path.startsWith(this.chat.cwd + "/") ? path.slice(this.chat.cwd.length + 1) : path;
    this.type(/\s/.test(short) ? `"${short}" ` : short + " ");
  }

  private type(text: string) {
    const at = this.input.selectionStart, before = this.input.value.slice(0, at);
    this.input.setRangeText((before && !/\s$/.test(before) ? " " : "") + text, at, this.input.selectionEnd, "end");
    this.fit();
    this.focus();
  }

  mic() {
    const note = this.el.querySelector<HTMLElement>(".heard")!;
    let timer = 0;
    return dictate(this.el.querySelector<HTMLElement>(".mic")!, (text) => {
      this.type(text);
    }, (s) => {
      clearTimeout(timer);
      note.textContent = s;
      note.hidden = !s;
      if (/^(Didn|Ready)/.test(s)) timer = window.setTimeout(() => (note.hidden = true), 4000);
    });
  }

  async addFiles(list?: FileList | null) {
    const skipped: string[] = [];
    for (const f of Array.from(list ?? [])) {
      if (IMAGE.test(f.type) && f.size <= 8_000_000) {
        const url = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.readAsDataURL(f); });
        const data = url.split(",")[1];
        const path = await invoke<string>("save_image", { data, ext: f.type.split("/")[1] });
        this.files.push({ path, data, mime: f.type });
        continue;
      }
      if (f.size > FILE_LIMIT) { skipped.push(f.name); continue; }
      let text = await f.arrayBuffer().then((b) => extract(f.name, new Uint8Array(b))).catch(() => "");
      if (!text.trim()) { skipped.push(f.name); continue; }
      if (text.length > DOC_LIMIT) text = `${text.slice(0, DOC_LIMIT)}\n[cut off here: the file is longer than what fits]`;
      this.docs.push({ name: f.name, text });
    }
    this.chips();
    if (!skipped.length) return;
    const note = this.el.querySelector<HTMLElement>(".heard")!;
    note.textContent = `Not attached: ${skipped.join(", ")}. No readable text in it (a scan, or an old .doc or .xls), or it is over 25 MB (images: 8 MB).`;
    note.hidden = false;
    setTimeout(() => (note.hidden = true), 6000);
  }

  chips() {
    drafts.set(this.chat.id, { files: this.files, docs: this.docs });
    const box = this.el.querySelector<HTMLElement>(".chips")!;
    box.innerHTML = this.files.map((f, i) => `<figure><img src="data:${f.mime};base64,${f.data}"><button data-i="${i}">${I.close}</button></figure>`).join("")
      + this.docs.map((d, i) => `<figure class="doc" title="${esc(d.name)}">${I.file}<span>${esc(d.name)}</span><button data-d="${i}">${I.close}</button></figure>`).join("");
    box.querySelectorAll<HTMLButtonElement>("button[data-i]").forEach((b) => b.addEventListener("click", () => { this.files.splice(+b.dataset.i!, 1); this.chips(); }));
    box.querySelectorAll<HTMLButtonElement>("button[data-d]").forEach((b) => b.addEventListener("click", () => { this.docs.splice(+b.dataset.d!, 1); this.chips(); }));
    this.status();
  }

  /** The transcript as keyed pieces. A piece that has not changed keeps its element, frames and all. */
  parts(): Part[] {
    const all = this.chat.messages, out: Part[] = [];
    const groups = new Map(replies(all).map(([from, to]) => [from, to]));
    let asked: Msg | undefined; // the message the next reply answers
    for (let n = 0; n < all.length; n++) {
      const m = all[n];
      if (m.role === "user") {
        asked = m;
        out.push(this.sent(m, n));
      } else if (m.role === "shell") {
        asked = undefined;
        out.push({ key: `m${n}`, sig: m.text, build: () => node(`<pre class="msg shell" data-n="${n}">${esc(m.text)}</pre>`) });
      } else {
        const to = groups.get(n)!;
        out.push(this.reply(n, to, asked));
        n = to;
      }
    }
    return out;
  }

  private sent(m: Msg, n: number): Part {
    const long = m.text.length > 700 || m.text.split("\n").length > 12, open = this.opened.has(`u${n}`);
    return { key: `m${n}`, sig: `${m.text}|${m.images?.length ?? 0}|${m.docs?.length ?? 0}|${open}`, build: () => {
      const el = node(`<div class="msg user${long && !open ? " clamped" : ""}" data-n="${n}">${(m.images ?? []).map(picture).join("")}${(m.docs ?? []).map((d) => `<span class="doc">${I.file}${esc(d)}</span>`).join("")}<div>${esc(m.text)}</div>${long ? `<button class="more" data-k="u${n}">${open ? "Show less" : "Show more"}</button>` : ""}</div>`);
      const text = el.querySelector<HTMLElement>(":scope > div")!;
      if (/(^|\s)[@$]|^\//.test(m.text)) text.innerHTML = paint(m.text, true);
      chips(text);
      fillPictures(el);
      return el;
    } };
  }

  private reply(from: number, to: number, asked?: Msg): Part {
    const list = this.chat.messages.slice(from, to + 1).map((m, i): [Msg, number] => [m, from + i]);
    const live = running.has(this.chat.id) && to === this.chat.messages.length - 1;
    const note = (m: Msg, n: number): Part => ({ key: `m${n}`, sig: m.text, build: () => node(m.text === "Memory updated" ? `<button class="msg memnote" data-m="memory">${I.memory}Memory updated</button>`
      : `<div class="msg ${m.role}" data-n="${n}">${esc(m.text)}</div>`) });
    // steps run together; what is said and what went wrong stay where they happened
    type Segment = { work?: [Msg, number][]; text?: [Msg, number][]; other?: [Msg, number] };
    const segments: Segment[] = [];
    for (const [m, n] of list) {
      const last = segments[segments.length - 1];
      const kind = m.role === "tool" || m.role === "thought" ? "work" : m.role === "assistant" ? "text" : "other";
      if (kind === "other") segments.push({ other: [m, n] });
      else if (last?.[kind]) last[kind]!.push([m, n]);
      else segments.push({ [kind]: [[m, n]] });
    }
    const spoken = list.filter(([m]) => m.role === "assistant");
    if (!spoken.length && !segments.some((s) => s.work)) return { key: `r${from}`, sig: list.map(([m]) => m.text).join("\n"), build: () => {
      const el = node("<div></div>");
      el.append(...list.map(([m, n]) => note(m, n).build()));
      return el;
    } };

    const show = state.settings.showTools, changed = asked?.changes ?? [];
    const lastWork = segments.reduce((at, s, i) => (s.work ? i : at), -1);
    const answered = segments.some((s, i) => i > lastWork && s.text);
    // a finished reply folds its working-out away under one line, leaving the answer
    const foldable = !live && lastWork >= 0, unfolded = this.opened.has(`f${from}`);
    const parts: Part[] = [];
    if (foldable) {
      const did = summary(list.filter(([m]) => m.role === "tool").map(([m]) => m.text), changed.length);
      const took = asked?.took ? `Worked for ${lasted(asked.took)}` : "";
      const label = [took, did].filter(Boolean).join(" · ") || "Thought it through";
      parts.push({ key: "fold", sig: `${label}|${unfolded}|${show}`, build: () => node(show
        ? `<button class="work${unfolded ? " open" : ""}" data-k="f${from}"><span>${esc(label)}</span>${I.chevron}</button>`
        : `<div class="work">${esc(label)}</div>`) });
    }
    segments.forEach((s, i) => {
      if (s.other) return void parts.push(note(...s.other));
      if (s.work) {
        if (!show || (foldable && !unfolded)) return;
        const current = live && i === segments.length - 1, head = s.work[0][1];
        const sig = s.work.map(([m, n]) => `${n}:${m.text.length}:${m.done}:${this.opened.has(`s${n}`)}`).join() + `|${current}|${this.opened.has(`g${head}`)}`;
        return void parts.push({ key: `w${head}`, sig, build: () => node(`<div class="steps">${group(s.work!, this.opened, current)}</div>`) });
      }
      const said = pieces(s.text!.map(([m]) => m.text).join("\n\n"));
      // what was said along the way folds too, but a widget is part of the answer wherever it came
      if (show && foldable && !unfolded && answered && i < lastWork && said.length === 1) return;
      said.forEach((piece, j) => {
        if (!piece.body.trim()) return;
        const key = `t${s.text![0][1]}.${j}`;
        parts.push(piece.widget ? { key, sig: piece.body, build: () => widget(piece.body, ui.preview) }
          : { key, sig: "", build: () => node('<div class="prose"></div>'),
              parts: blocks(piece.body).map((b, k) => ({ key: `b${k}`, sig: b, build: () => this.block(b) })) });
      });
    });

    const last = spoken[spoken.length - 1];
    if (!live) {
      const wrote = list.filter(([m]) => m.role === "tool" && !m.failed).map(([m]) => m.text);
      const said = spoken.map(([m]) => m.text).join("\n");
      parts.push({ key: "made", sig: `${wrote.length}:${said.length}`, build: () => madeCard(wrote, said, this.chat.cwd, ui.file) });
    }
    if (changed.length && !live) {
      const turnAt = this.chat.messages.indexOf(asked!);
      parts.push({ key: "changes", sig: `${turnAt}:${changed.length}`, build: () => node(changesCard(changed, turnAt)) });
    }
    const who = last ? [last[0].provider && fullName(last[0].provider, last[0].model ?? ""), ago(last[0].at)].filter(Boolean).join(" · ") : "";
    return {
      key: `r${from}`, sig: "", parts,
      build: () => node(`<div class="msg ai"></div>`),
      after: (el) => {
        Object.assign(el.dataset, { n: String(last ? last[1] : from), from: String(from), to: String(to) });
        this.footer(el, who, !live && !!spoken.length);
      },
    };
  }

  /** One paragraph, list, table or fence of the assistant's words. */
  private block(text: string): HTMLElement {
    const el = node(`<div class="block">${render(text)}</div>`);
    const actions: Actions = { preview: ui.preview, run: this.chat.kind === "code" ? (command) => ui.terminal(this.chat.cwd, command) : undefined };
    decorate(el, actions);
    documentCards(el);
    chips(el);
    const list = cite(el);
    if (list.length) el.dataset.sources = JSON.stringify(list);
    return el;
  }

  /** Copy, quote, retry, the reply's sources and who wrote it: rebuilt only when one of those changes. */
  private footer(el: HTMLElement, who: string, show: boolean) {
    const found = new Map<string, Source>();
    el.querySelectorAll<HTMLElement>(":scope > .prose > .block[data-sources]").forEach((p) => (JSON.parse(p.dataset.sources!) as Source[]).forEach((s) => found.set(s.url, s)));
    let bar = el.querySelector<HTMLElement>(":scope > .actions");
    if (!show) return void bar?.remove();
    bar ??= node('<div class="actions"></div>');
    if (bar !== el.lastElementChild) el.append(bar);
    const n = found.size;
    put(bar, `<button class="icon" data-m="copy" title="Copy">${I.copy}</button><button class="icon" data-m="quote" title="Reply to this">${I.back}</button>
      <button class="icon" data-m="retry" title="Retry">${I.retry}</button>${n ? `<button class="sourcesbtn" data-m="sources" data-list="${esc(JSON.stringify([...found.values()]))}">${n} source${n === 1 ? "" : "s"}</button>` : ""}<span>${esc(who)}</span>`);
    bar.classList.toggle("cited", !!n);
  }

  /** Everything said in the reply that holds this element. */
  said(el: HTMLElement): string {
    const block = el.closest<HTMLElement>("[data-from]");
    if (!block) return this.chat.messages[+(el.closest<HTMLElement>("[data-n]")?.dataset.n ?? -1)]?.text ?? "";
    return this.chat.messages.slice(+block.dataset.from!, +block.dataset.to! + 1).filter((m) => m.role === "assistant").map((m) => m.text).join("\n\n");
  }

  draw(follow = true) {
    const stick = follow && this.landed && this.below() < 80, at = this.log.scrollTop;
    this.el.classList.toggle("fresh", !this.chat.messages.length);
    const had = this.shown, now = this.chat.messages.length, run = running.get(this.chat.id);
    this.shown = now;
    if (!now) this.log.replaceChildren();
    else {
      if (this.column.parentElement !== this.log) this.log.replaceChildren(this.column);
      const parts = this.parts();
      if (run) parts.push({ key: "busy", sig: this.chat.provider, build: () => node(`<div class="thinking">${buddy(this.chat.provider)}<span></span><time></time></div>`) });
      sync(this.column, parts);
      this.clock();
      if (had >= 0 && now > had) this.column.querySelectorAll<HTMLElement>(":scope > [data-n]").forEach((m) => { if (+m.dataset.n! >= had) m.classList.add("arrive"); });
    }
    // the running time counts up between events too
    if (run && !this.tick) this.tick = window.setInterval(() => this.clock(), 1000);
    if (!run) { clearInterval(this.tick); this.tick = 0; }
    minimap(this.log, this.el.querySelector<HTMLElement>(".minimap")!);
    this.tasks();
    this.queue();
    drawApproval(this.el.querySelector<HTMLElement>(".approval")!, this.chat);
    if (!this.landed) this.land(); else this.log.scrollTop = stick ? this.log.scrollHeight : at;
    this.jump();
    this.status();
  }

  clock() {
    const run = running.get(this.chat.id), box = this.column.querySelector(".thinking");
    if (!run || !box) return;
    box.querySelector("span")!.textContent = `${run.phase ?? "Working"}…`;
    box.querySelector("time")!.textContent = working(run.since);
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
    put(q(".model"), `${logo(c.provider)}<span>${esc(modelName(c.provider, c.model))}</span>${c.effort && effortsFor(c.provider, c.model).length ? `<em data-level="${c.effort}">${cap(c.effort)}</em>` : ""}${state.settings.fast && c.provider === "codex" ? "<em>⚡</em>" : ""}`);
    q(".model").classList.toggle("spent", !!exhausted(c.provider));
    q(".model").title = `${p?.label ?? c.provider} — change model`;
    q(".nomemory").hidden = !c.noMemory;
    // the box wears the thinking level, and the visitor is whoever you're talking to
    q(".composer").dataset.effort = effortsFor(c.provider, c.model).length ? c.effort : "";
    const planning = !!c.plan && PLANS.has(c.provider), bypass = !planning && state.settings.yolo;
    put(q(".yolo"), `${I.shield}<span>${planning ? "Plan first" : bypass ? "Bypass" : "Ask first"}</span>`);
    q(".yolo").title = planning ? "Reads and proposes, changes nothing" : bypass ? "Runs commands and edits without asking" : "May edit files in this folder only";
    q(".yolo").classList.toggle("on", bypass);
    q(".yolo").classList.toggle("planning", planning);
    const code = c.kind === "code";
    q(".yolo").hidden = !code;
    put(q(".folder"), `${I.folder} ${esc(c.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "/")}`);
    q(".folder").title = c.cwd;
    const fresh = !c.messages.length, hour = new Date().getHours();
    q(".folder").hidden = !code || fresh; // the headline already names it
    put(q(".hero h1"), code
      ? `Start a chat in <button data-a="folder" title="${esc(c.cwd)}">${I.folder}${esc(c.cwd === env.home ? "home" : c.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "/")}</button>`
      : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");
    const run = running.get(c.id);
    this.input.placeholder = run ? (run.input ? "Type to answer a running command…" : "Queue your next message…") : fresh ? (code ? "What do you want to build?" : "How can I help?") : "Reply, or !command to run it in your shell";
    const pet = q(".cat");
    if (pet.dataset.who !== c.provider) { pet.dataset.who = c.provider; pet.firstElementChild!.innerHTML = walkerFrames(c.provider); }
    this.strip.draw(c, run, !!this.input.value || !!this.attached);
    const busy = !!run && !this.input.value && !this.attached;
    const warn = blocked(c, this.input.value);
    q(".warn").textContent = warn;
    q(".warn").hidden = !warn;
    put(q(".send"), busy ? I.stop : I.send);
    q(".send").title = busy ? "Stop" : run && !run.input ? "Queue message" : "Send";
    q(".send").classList.toggle("idle", !busy && !this.input.value.trim() && !this.attached);
    const meter: string[] = [];
    for (const { label, used } of windows(c.provider)) {
      meter.push(`<span title="${label}: ${Math.round((1 - used) * 100)}% left — click for limits and resets">${label}<b><u style="width:${(1 - used) * 100}%"></u></b></span>`);
    }
    put(q(".meter"), meter.join(""));
    const { used, size } = c.context ?? {}, ring = q(".context");
    ring.hidden = !used || !size;
    if (used && size) {
      const full = Math.min(1, used / size);
      ring.style.setProperty("--full", String(full));
      ring.classList.toggle("high", full > 0.8);
      ring.title = `Context: ${Math.round(full * 100)}% used (${Math.round(used / 1000)}k of ${Math.round(size / 1000)}k tokens)`;
    }
  }

  async send() {
    const text = this.input.value.trim();
    const run = running.get(this.chat.id);
    if (run?.input) {
      run.input(this.input.value + "\n");
      this.input.value = "";
      this.fit();
      return;
    }
    if (!text && !this.attached) return;
    this.input.value = "";
    this.fit();
    if (command(this.chat, text)) return;
    const item = { text, files: this.files, docs: this.docs };
    this.files = [];
    this.docs = [];
    this.chips();
    if (!run) return dispatch(this.chat, item);
    enqueue(this.chat.id, item);
    this.draw();
  }
}

function dispatch(chat: Chat, { text, files, docs }: Queued) {
  // a message going out is what you want to see
  views.forEach((v) => v.chat.id === chat.id && requestAnimationFrame(() => { v.landed = v.stuck = true; v.log.scrollTop = v.log.scrollHeight; }));
  if (text.startsWith("!")) shell(chat, text.slice(1).trim());
  else if (mayDrift(chat, text)) void elsewhere(chat, text, files, docs);
  else void turn(chat, text || `Describe the attached ${files.length ? "image" : "file"}.`, files, docs);
}

/** Split Threads: settles which chat a message belongs in before sending it. */
async function elsewhere(chat: Chat, text: string, files: Queued["files"], docs: Doc[] = []) {
  let stopped = false;
  // counts as running, so that what you send meanwhile waits its turn
  running.set(chat.id, { label: chat.title, since: Date.now(), phase: "Checking which project this is", stop: () => { stopped = true; } });
  changed(chat);
  ui.refresh();
  const target = await split(chat, text, () => stopped).catch(() => chat);
  running.delete(chat.id);
  if (!chatById(chat.id)) return;
  if (stopped) {
    // nothing was sent: the message goes back to where you can edit it
    enqueue(chat.id, { text, files, docs }, true);
    changed(chat);
    ui.refresh();
    return;
  }
  if (target !== chat) {
    if (ui.active() === chat.id) ui.show(target);
    changed(chat);
    setTimeout(() => drain(chat));
  }
  void turn(target, text, files, docs);
}

/** A message from your phone or another browser. No `!command`: that stays at this computer. */
export function post(chat: Chat, text: string) {
  if (text.startsWith("!")) throw new Error("Shell commands can only be run at the computer");
  if (running.has(chat.id)) { enqueue(chat.id, { text, files: [] }); changed(chat); }
  else dispatch(chat, { text, files: [] });
}

/** Sends the next queued message, if the chat is free. */
export function drain(chat: Chat) {
  if (running.has(chat.id) || !chatById(chat.id)) return;
  waiting.delete(chat.id);
  const next = take(chat.id);
  if (next) dispatch(chat, next);
}

/** Chats to carry on with even though their reply was stopped. */
const jumped = new Set<string>();
function sendNow(chat: Chat, index: number) {
  const item = take(chat.id, index);
  if (!item) return;
  enqueue(chat.id, item, true);
  const run = running.get(chat.id);
  if (run) { jumped.add(chat.id); run.stop(); }
  else drain(chat);
}

const changed = (chat: Chat) => views.forEach((v) => v.chat.id === chat.id && v.later());

function finish(chat: Chat) {
  dispatchEvent(new Event("reply-done"));
  running.delete(chat.id);
  chat.updated = Date.now();
  chat.settled = undefined;
  if (ui.active() !== chat.id) chat.unread = true;
  save();
  changed(chat);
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
    if (e.kind === "exit") {
      if (e.data !== "0") add(`\n[exit ${e.data}]`);
      finish(chat);
      // after a failed command, what was queued waits for you
      if (jumped.delete(chat.id) || e.data === "0") setTimeout(() => drain(chat));
    }
    else add(e.kind === "memory" ? `\n[${e.data}]` : e.data);
  });
  running.set(chat.id, { label: `$ ${command}`, since: Date.now(), stop: () => invoke("proc_kill", { id }), input: (t) => { add(t); invoke("proc_stdin", { id, data: t }); } });
  changed(chat);
  ui.refresh();
  invoke("shell_start", { id, command, cwd: chat.cwd }).catch((e) => { add(String(e)); finish(chat); });
}

/** Earlier turns, for a provider that has no session of its own for this chat. */
function transcript(messages: Msg[], prompt: string): string {
  const past: string[] = [];
  let size = 0;
  for (const m of [...messages].reverse()) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const line = `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`;
    if ((size += line.length) > 14_000) break;
    past.unshift(line);
  }
  return past.length ? `[Earlier conversation, possibly with a different assistant — continue it]\n${past.join("\n\n")}\n\n[New message]\nUser: ${prompt}` : prompt;
}

/** What an assistant that ran out had already done, so the next one doesn't do it twice. */
function progress(since: Msg[], todos: Chat["todos"]): string {
  const done = since.filter((m) => m.role === "tool" || m.role === "assistant").map((m) => (m.role === "tool" ? `- ${m.text}` : m.text)).join("\n") +
    (todos?.length ? `\nTask list: ${todos.map((t) => `${t.text} (${t.status})`).join("; ")}` : "");
  return done ? `\n\n[Another assistant started on this and ran out of usage partway. Check the current state of the files before redoing anything. So far:]\n${done.slice(-6000)}` : "";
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

/** Puts a question in the chat, and says so if you are looking elsewhere. */
function approve(chat: Chat, request: { tool: string; detail: string; why?: string; rules: string[] }): Promise<boolean> {
  if (request.rules.length && request.rules.every((r) => granted(chat).includes(r))) return Promise.resolve(true);
  announce(chat, "Waiting for you");
  return ask(chat, { id: uid(), who: PROVIDERS[chat.provider].label, ...request }, () => { changed(chat); ui.refresh(); });
}

const hostFor = (chat: Chat): Host => ({
  confirm: (tool, detail, rule) => approve(chat, { tool, detail, rules: rule ? [rule] : [] }),
  browser: (url) => ui.agentBrowser(url),
});

/** Sends a message and resolves once the reply is over: true if it ended well. */
export async function turn(chat: Chat, prompt: string, images: Turn["images"] = [], docs: Doc[] = []): Promise<boolean> {
  const present = (key: string) => installed().some((p) => p.key === key);
  if (!present(chat.provider)) {
    chat.messages.push({ role: "error", text: `${PROVIDERS[chat.provider]?.label ?? chat.provider} isn't installed — pick another model.` });
    finish(chat);
    return false;
  }
  const first = !chat.messages.some((m) => m.role === "assistant");
  chat.context = undefined;
  if (chat.title === "New chat") chat.title = quickTitle(prompt);
  const at = chat.messages.length;
  // a finished list belongs to the last request
  if (chat.todos?.every((t) => t.status === "completed")) chat.todos = undefined;
  const sent: Msg = { role: "user", text: prompt, images: images.map((i) => `data:${i.mime};base64,${i.data}`), docs: docs.map((d) => d.name) };
  chat.messages.push(sent);
  void shelveImages(sent).then((moved) => moved && save());
  chat.settled = undefined;
  let stopped = false, stop = () => {};
  const run: Running = { label: chat.title, since: Date.now(), phase: "Thinking", stop: () => { stopped = true; withdraw(chat.id); stop(); } };
  running.set(chat.id, run);
  changed(chat);
  ui.refresh();

  let reply: Msg | null = null, answer = "", failed = false, limit = "";
  const tried = new Set<string>();

  /** Hands the message to whoever is next; false when there is nobody. */
  const handOver = async (why: string) => {
    tried.add(chat.provider);
    const next = await successor(tried);
    if (!next) return false;
    const from = PROVIDERS[chat.provider].label;
    moveTo(chat, next.key, next.model);
    const local = PROVIDERS[next.key].local ? ` · running ${next.model} on this computer` : "";
    chat.messages.push({ role: "note", text: `${from} ${why} — continued in ${PROVIDERS[next.key].label}${local}` });
    changed(chat);
    return true;
  };

  const asked = chat.messages[at];
  const snapshot = () => chat.kind === "code" ? invoke<{ top: string; tree: string }>("git_snapshot", { cwd: chat.cwd }).catch(() => null) : Promise.resolve(null);
  const before = await snapshot();
  try {
    while (!stopped) {
      const key = chat.provider, provider = PROVIDERS[key];
      if (state.settings.handoff && isSpent(key) && (await handOver("is out of usage"))) continue;
      const session = provider.resumes ? chat.sessions[key] ?? "" : "";
      const full = await expand(chat, prompt) + docs.map((d) =>
        `\n\n[The user attached a file, “${d.name}”.]\n<file name="${d.name.replace(/"/g, "")}">\n${d.text}\n</file>`).join("");
      const send = session ? full : transcript(chat.messages.slice(0, at), full) + (tried.size ? progress(chat.messages.slice(at + 1), chat.todos) : "");
      const emit = (e: Ev) => {
        if (e.kind === "session") chat.sessions[key] = e.id;
        else if (e.kind === "phase") run.phase = e.text;
        else if (e.kind === "text") {
          run.phase = "Writing";
          if (!reply) chat.messages.push((reply = { role: "assistant", text: "", provider: key, model: chat.model, at: Date.now() }));
          reply.text += e.text;
          answer += e.text;
        } else if (e.kind === "tool") {
          run.phase = /search|fetch/i.test(e.text.split(":")[0]) ? "Searching the web" : "Working";
          reply = null;
          chat.messages.push({ role: "tool", text: e.text, call: e.id, detail: e.detail, diff: e.diff });
        } else if (e.kind === "result") {
          // ids can repeat from one reply to the next, so only this one's are looked at
          const call = chat.messages.slice(at).reverse().find((m) => m.call === e.id && !m.done);
          if (call) Object.assign(call, { done: true, output: e.output || undefined, failed: e.failed || undefined });
        } else if (e.kind === "thought") {
          run.phase = "Thinking";
          reply = null;
          const last = chat.messages[chat.messages.length - 1];
          if (last.role === "thought") last.text = (last.text + e.text).slice(-12_000);
          else chat.messages.push({ role: "thought", text: e.text });
        } else if (e.kind === "context") chat.context = { ...chat.context, ...(e.used ? { used: e.used } : {}), ...(e.size ? { size: e.size } : {}) };
        else if (e.kind === "note") { chat.messages.push({ role: "note", text: e.text }); reply = null; }
        else if (e.kind === "todos") { chat.todos = e.todos; reply = null; }
        else if (e.kind === "limits") Object.assign(state.limits, e.windows);
        else if (e.kind === "usage") { chat.tokens = e.input + e.output; chat.cost = (chat.cost ?? 0) + (e.cost ?? 0); }
        else {
          reply = null;
          const id = `${key}/${chat.model}`;
          if (chat.model && /usage credits|insufficient (credits|balance|quota)/i.test(e.text) && !state.settings.paid.includes(id)) state.settings.paid.push(id);
          if (isLimit(e.text)) limit = e.text; // held back: someone else may be able to carry on
          else { failed = true; chat.messages.push({ role: "error", text: e.text }); }
        }
        changed(chat);
      };

      let model = chat.model;
      if (!model && (provider.local || key === "qwen")) model = (await provider.models(state.settings))[0]?.[0] ?? "";
      // Claude takes it apart from the message, so it can be given every time without repeating in the chat
      const memory = session && key !== "claude" ? "" : await briefing(chat);
      if (stopped) break;
      limit = "";
      failed = false;
      reply = null;
      const proc = provider.run({ prompt: send, model, effort: chat.effort, session, cwd: chat.cwd, yolo: chat.kind === "code" && state.settings.yolo, guide: GUIDE,
                                  memory, images, urls: state.settings, fast: state.settings.fast, plan: chat.kind === "code" && !!chat.plan, context: state.settings.localContext,
                                  host: chat.kind === "code" ? hostFor(chat) : undefined,
                                  allowed: granted(chat), ask: (r) => approve(chat, r) }, emit);
      stop = proc.stop;
      await proc.done;
      withdraw(chat.id);
      if (key === "codex") await refreshCodex();
      state.recent = [[key, chat.model] as [string, string], ...state.recent.filter(([p, m]) => p !== key || m !== chat.model)].slice(0, 6);
      if (limit && !stopped) {
        markSpent(key);
        if (state.settings.handoff && (await handOver("ran out of usage"))) continue;
        failed = true;
        chat.messages.push({ role: "error", text: limit });
      }
      break;
    }
  } catch (e) { failed = true; chat.messages.push({ role: "error", text: String(e) }); }
  if (stopped) chat.messages.push({ role: "note", text: "stopped" });
  asked.took = Date.now() - run.since;
  const after = before && (await snapshot());
  if (before && after && after.tree !== before.tree) {
    const patch = await invoke<string>("git_changes", { top: after.top, from: before.tree, to: after.tree }).catch(() => "");
    const files = parsePatch(patch);
    if (files.length) { await shelve(files); asked.changes = files; }
  }
  if (answer) {
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    invoke("chat_log", { id: chat.id, text: `## ${stamp} · user\n${prompt}\n\n## ${stamp} · assistant (${chat.provider})\n${answer.trim()}\n\n` });
  }
  if (!chatById(chat.id)) { running.delete(chat.id); return false; }
  finish(chat);
  const ok = !stopped && !failed && !!answer;
  if (!stopped) announce(chat, answer ? "Reply ready" : "Stopped with an error");
  if (first && answer && state.settings.autoName && chat.named !== "user") modelTitle(chat);
  if (answer) learn(chat, prompt, answer);
  // a plan that ran out is tried again when it comes back
  if (limit && failed && state.settings.resumeQueue && exhausted(chat.provider)) {
    enqueue(chat.id, { text: answer ? "Continue where you left off." : prompt, files: answer ? [] : images, docs: answer ? [] : docs }, true);
    waiting.set(chat.id, chat.provider);
    chat.messages.push({ role: "note", text: `Queued to try again when ${PROVIDERS[chat.provider].label} resets, in ${until(Math.max(...windows(chat.provider).map((w) => (w.used >= 0.999 ? w.resets : 0))))}` });
    save();
    changed(chat);
  } else if (jumped.delete(chat.id) || ok) setTimeout(() => drain(chat));
  return ok;
}

/** Keeps memory up to date: always when asked to in words, otherwise only if generating is on. */
function learn(chat: Chat, prompt: string, answer: string) {
  if (!state.settings.memory || chat.noMemory) return;
  const asked = /^\s*(please\s+)?(remember|forget)\b/i.test(prompt);
  if (!asked && !state.settings.memoryGenerate) return;
  updateMemory(`User: ${prompt}\n\nAssistant: ${answer.slice(0, 2000)}`, chat).then((n) => {
    if (!n || !chatById(chat.id)) return;
    chat.messages.push({ role: "note", text: "Memory updated" });
    save();
    changed(chat);
  }).catch(() => {});
}
