// Harnesser Web: the chats on your computer, from a phone or another browser. The computer does the work;
// this page shows it and passes on what you type.
import "katex/dist/katex.min.css";
import "./remote.css";
import { esc, render } from "../md";

type Summary = { id: string; title: string; kind: string; agent: string; updated: number; running: boolean; waiting: boolean };
type Full = Summary & { provider: string; model: string; modelName: string; phase: string; queued: string[];
  messages: { role: string; text: string; failed?: boolean; done?: boolean }[];
  todos: { text: string; status: string }[]; ask: { id: string; who: string; tool: string; detail: string; why: string } | null };

const TOKEN = "harnesser.token";
const given = /[#&]t=([0-9a-f]{64})/.exec(location.hash)?.[1];
if (given) {
  localStorage.setItem(TOKEN, given);
  history.replaceState(null, "", location.pathname);
}
const app = document.querySelector<HTMLElement>("#app")!;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector<T>(s)!;

async function call<T = unknown>(method: string, params: object = {}): Promise<T> {
  const r = await fetch("/api", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${localStorage.getItem(TOKEN) ?? ""}` },
                                 body: JSON.stringify({ method, params }), signal: AbortSignal.timeout(25_000) });
  if (r.status === 401) { localStorage.removeItem(TOKEN); unpaired(); throw new Error("Not paired"); }
  if (!r.ok) throw new Error(await r.text());
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.ok as T;
}

let timer = 0;
/** What is on screen: each change of screen makes earlier answers stale. */
let screen = 0;
let again: () => Promise<void> = async () => {};

function every(ms: () => number, load: () => Promise<void>) {
  const mine = ++screen;
  again = async () => {
    clearTimeout(timer);
    if (document.hidden) return;
    try { await load(); offline(""); } catch (e: any) { offline(e.message === "Not paired" ? "" : "Can't reach your computer. Is Harnesser open?"); }
    clearTimeout(timer);
    if (mine === screen) timer = window.setTimeout(() => void again(), ms());
  };
  void again();
}
document.addEventListener("visibilitychange", () => void again());

const offline = (text: string) => { const box = app.querySelector<HTMLElement>(".offline"); if (box) { box.textContent = text; box.hidden = !text; } };

function unpaired() {
  screen++;
  clearTimeout(timer);
  app.innerHTML = `<main class="pair"><h1>Ĥ</h1><p>Open Harnesser on your computer, go to <b>Settings → Phone &amp; web</b>, and scan the code or open the link there.</p>${forget}</main>`;
}

const inApp = /HarnesserAndroid/.test(navigator.userAgent);
/** The app keeps the link it was paired with, so it needs its own way to let go of it. */
const forget = inApp ? '<a class="openapp" href="harnesser://forget">Disconnect this phone</a>' : "";

function list() {
  if (history.state?.chat) history.replaceState(null, "");
  app.innerHTML = `<header><b>Harnesser</b><span></span><button id="new-chat">New chat</button><button id="new-code">New session</button></header>
    <p class="offline" hidden></p><main id="chats"><p class="none">Loading…</p></main>
    ${forget}${!inApp && /Android/.test(navigator.userAgent) ? `<a class="openapp" href="harnesser://pair?link=${encodeURIComponent(`${location.origin}/#t=${localStorage.getItem(TOKEN)}`)}">Open in the Android app</a>` : ""}`;
  let projects: { id: string; name: string }[] = [], shown = "";
  const start = async (kind: string, project = "") => open((await call<{ id: string }>("new", { kind, project })).id);
  $("#new-chat").onclick = () => void start("chat");
  $("#new-code").onclick = () => {
    if (!projects.length) return void start("code");
    $("#chats").innerHTML = `<p class="none">Where should it work?</p>` + [{ id: "", name: "Default folder" }, ...projects]
      .map((p) => `<button class="row" data-project="${esc(p.id)}"><b>${esc(p.name)}</b></button>`).join("");
    shown = "";
  };
  $("#chats").onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".row");
    if (!b) return;
    if (b.dataset.project !== undefined) void start("code", b.dataset.project);
    else open(b.dataset.id!);
  };
  every(() => 3000, async () => {
    const data = await call<{ chats: Summary[]; projects: typeof projects }>("list");
    projects = data.projects;
    if ($("#chats").querySelector("[data-project]")) return;
    const html = data.chats.map((c) => `<button class="row" data-id="${esc(c.id)}"><b>${esc(c.title)}</b>
      <small>${esc(c.agent)}${c.waiting ? ' · <i class="waiting">waiting for you</i>' : c.running ? ' · <i class="running">working</i>' : ""}</small></button>`).join("")
      || '<p class="none">No chats yet.</p>';
    if (html !== shown) $("#chats").innerHTML = shown = html;
  });
}

const drafts = new Map<string, string>();

function open(id: string) {
  // so the phone's back button returns to the list
  if (history.state?.chat !== id) history.pushState({ chat: id }, "");
  app.innerHTML = `<header><button id="back" aria-label="All chats">‹</button><b id="title"></b><span></span><button id="who"></button></header>
    <p class="offline" hidden></p><main id="log"></main>
    <section id="ask" hidden></section><section id="models" hidden></section>
    <footer><small id="status"></small><div><textarea id="text" rows="1" placeholder="Message"></textarea><button id="send">Send</button><button id="stop" hidden>Stop</button></div></footer>`;
  const input = $<HTMLTextAreaElement>("#text"), log = $("#log");
  let chat: Full | null = null, shown = "", asked = "";
  const fit = () => { input.style.height = "auto"; input.style.height = Math.min(160, input.scrollHeight) + "px"; };
  input.value = drafts.get(id) ?? "";
  fit();
  input.oninput = () => { drafts.set(id, input.value); fit(); };
  const act = async (work: Promise<unknown>) => {
    try { await work; await again(); } catch (e: any) { offline(e.message); }
  };
  $("#back").onclick = () => history.back();
  $("#stop").onclick = () => void act(call("stop", { id }));
  $("#send").onclick = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = ""; drafts.delete(id); fit();
    try { await call("send", { id, text }); await again(); }
    catch (e: any) { input.value = text; drafts.set(id, text); offline(e.message); }
  };
  $("#who").onclick = async () => {
    const box = $("#models");
    if (!box.hidden) { box.hidden = true; return; }
    const agents = await call<{ key: string; label: string; models: [string, string][] }[]>("agents");
    box.innerHTML = agents.map((a) => `<h4>${esc(a.label)}</h4>` + (a.models.length ? a.models : [["", "Default"]])
      .map(([m, name]) => `<button data-p="${esc(a.key)}" data-m="${esc(m)}" class="${chat?.provider === a.key && chat.model === m ? "on" : ""}">${esc(name)}</button>`).join("")).join("");
    box.hidden = false;
  };
  $("#models").onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-p]");
    if (!b) return;
    $("#models").hidden = true;
    void act(call("model", { id, provider: b.dataset.p, model: b.dataset.m }));
  };
  $("#ask").onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-allow]");
    if (!b || !chat?.ask) return;
    $("#ask").hidden = true;
    void act(call("answer", { id, ask: chat.ask.id, allow: b.dataset.allow === "1" }));
  };

  every(() => (chat?.running ? 1200 : 4000), async () => {
    const next = await call<Full>("chat", { id });
    if (!log.isConnected) return;
    chat = next;
    $("#title").textContent = next.title;
    $("#who").textContent = next.modelName || next.agent;
    $("#stop").hidden = !next.running;
    const done = next.todos.filter((t) => t.status === "completed").length;
    $("#status").textContent = [next.running ? next.phase || "Working" : "", next.todos.length ? `${done} of ${next.todos.length} tasks` : "",
                                next.queued.length ? `${next.queued.length} queued` : ""].filter(Boolean).join(" · ");
    const html = next.messages.map((m) => m.role === "assistant" ? `<article class="ai">${render(m.text)}</article>`
      : m.role === "user" ? `<article class="me">${esc(m.text)}</article>`
      : m.role === "tool" ? `<p class="tool ${m.failed ? "failed" : ""}">${m.done === false ? "…" : "›"} ${esc(m.text)}</p>`
      : m.role === "thought" ? "" : `<p class="${m.role === "error" ? "error" : "note"}">${esc(m.text.slice(-2000))}</p>`).join("");
    if (html !== shown) {
      const bottom = !shown || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      log.innerHTML = shown = html;
      if (bottom) log.scrollTop = log.scrollHeight;
    }
    const q = next.ask;
    $("#ask").hidden = !q;
    if (q && q.id !== asked) {
      asked = q.id;
      $("#ask").innerHTML = `<b>${esc(q.who)} wants to ${esc(q.tool === "Bash" || q.tool === "run" ? "run a command" : q.tool)}</b>${q.why ? `<p>${esc(q.why)}</p>` : ""}<pre>${esc(q.detail)}</pre>
        <div><button data-allow="0">Deny</button><button data-allow="1" class="primary">Allow once</button></div>`;
    }
  });
  // links leave in a new tab, so this page keeps its place
  log.onclick = (e) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    // the app has no second window: it sends a plain visit elsewhere to the browser
    if (/^https?:/i.test(a.href)) inApp ? location.assign(a.href) : window.open(a.href, "_blank", "noopener");
  };
}

addEventListener("popstate", () => (history.state?.chat ? open(history.state.chat) : list()));
localStorage.getItem(TOKEN) ? list() : unpaired();
