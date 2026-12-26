// One browser tab: an address bar, device sizes, a way to hand the page to the chat, and a start page
// listing the dev servers running on this computer. The page itself is a native webview laid over `.frame`.
import { invoke, onNav } from "./api";
import { I } from "./icons";
import { esc } from "./md";
import { env, save, state, ui } from "./state";
import "./web.css";

export type Server = { port: number; name: string; url: string };

const DEV = /node|bun|deno|python|ruby|php|java|vite|next|cargo|^go$|rails|puma|gunicorn|uvicorn|nginx|httpd|caddy|hugo|jekyll/i;

/** Programs on this computer that are serving something a browser could open. */
export async function localServers(): Promise<Server[]> {
  if (env.os === "windows") return [];
  const out = await invoke<string>("proc_capture", { bin: "lsof", args: ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "cn"] }).catch(() => "");
  const found = new Map<number, string>();
  let name = "";
  for (const line of out.split("\n")) {
    if (line[0] === "c") name = line.slice(1);
    const port = line[0] === "n" ? +(line.match(/:(\d+)$/)?.[1] ?? 0) : 0;
    if (port >= 1024 && port < 49152 && DEV.test(name)) found.set(port, name);
  }
  return [...found].sort(([a], [b]) => a - b).slice(0, 12).map(([port, name]) => ({ port, name, url: `http://localhost:${port}` }));
}

export function normalise(input: string): string {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(s)) return "http://" + s;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s)) return "https://" + s;
  return state.settings.search + encodeURIComponent(s);
}

const ICON = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const DEVICES = [
  { key: "full", width: 0, label: "Fill the panel", icon: ICON('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>') },
  { key: "tablet", width: 768, label: "Tablet, 768 wide", icon: ICON('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>') },
  { key: "phone", width: 390, label: "Phone, 390 wide", icon: I.phone },
];
const LOCK = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');

export type Web = { go(url: string): Promise<void>; sync(): void; focus(): void; destroy(): void; url: string };

export function web(el: HTMLElement, id: string, first: string, shown: () => boolean, moved: (title: string) => void): Web {
  el.innerHTML = `<div class="bar nav">
      <button class="icon" data-nav="back" title="Back">${I.back}</button><button class="icon" data-nav="forward" title="Forward">${I.forward}</button>
      <button class="icon" data-nav="reload" title="Reload">${I.retry}</button>
      <label class="address"><i>${I.search}</i><input placeholder="Search or enter an address" spellcheck="false"></label>
      <button class="errors" data-do="errors" title="Ask the assistant to fix the page's errors" hidden></button>
      <button class="icon" data-do="device"></button>
      <button class="icon" data-do="ask" title="Put this page in the chat">${I.side}</button>
      <button class="icon" data-do="home" title="Start page">${ICON('<path d="M4 11 12 4l8 7M6 10v10h12V10"/>')}</button></div>
    <div class="load" hidden></div>
    <div class="view"><div class="frame"></div><div class="start"></div></div>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const input = q<HTMLInputElement>("input"), frame = q(".frame"), start = q(".start"), errors = q(".errors");
  let made = false, opening = false, home = true, device = 0, problems: string[] = [], timer = 0;

  const rect = () => { const r = frame.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, exact: device > 0 }; };
  // the page is a native webview above the interface, so hide it under menus, dialogs, other tabs and the start page
  const sync = () => { if (made) void invoke("browser_bounds", { id, ...rect(), visible: !home && shown() && !document.querySelector(".overlay") }); };
  const sized = () => {
    const d = DEVICES[device];
    frame.style.width = d.width ? `min(${d.width}px, 100%)` : "100%";
    el.classList.toggle("device", !!d.width);
    const b = q("[data-do=device]");
    b.innerHTML = d.icon;
    b.title = `${d.label} — click to change`;
    sync();
  };

  const drawStart = async () => {
    const list = (items: { url: string; title: string; small: string }[]) =>
      items.map((i) => `<button data-url="${esc(i.url)}"><b>${esc(i.title)}</b><small>${esc(i.small)}</small></button>`).join("");
    const paint = (servers: Server[] | null) => {
      const recent = state.settings.recentPages.map((url) => ({ url, title: url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), small: "" }));
      start.innerHTML = `<div><h3>Running on this computer</h3><div class="cards">${
        servers === null ? '<p>Looking…</p>' : servers.length ? list(servers.map((s) => ({ url: s.url, title: `localhost:${s.port}`, small: s.name })))
          : "<p>No dev server yet. Start one, or ask the assistant to, and it shows up here.</p>"}</div>
        ${recent.length ? `<h3>Recent</h3><div class="cards rows">${list(recent)}</div>` : ""}</div>`;
    };
    paint(null);
    paint(await localServers());
  };
  const showStart = (on: boolean) => {
    home = on;
    start.hidden = !on;
    if (on) { input.value = ""; errors.hidden = true; void drawStart(); }
    else if (made) input.value = page.url;
    sync();
  };

  const go = async (to: string) => {
    if (!to.trim() || opening) return;
    const target = normalise(to);
    input.value = page.url = target;
    showStart(false);
    input.value = target;
    if (made) return void (await invoke("browser_nav", { id, action: "go", url: target }));
    opening = true;
    try { await invoke("browser_open", { id, url: target, ...rect() }); made = true; frame.innerHTML = ""; sync(); }
    catch (e) { frame.innerHTML = `<div class="hint">${esc(String(e))}</div>`; }
    opening = false;
  };

  /** What the page has complained about since it loaded. */
  const check = async () => {
    const got = await invoke<string>("browser_eval", { id, js: "window.__hxErrors || []" }).then((s) => JSON.parse(s)).catch(() => []);
    problems = Array.isArray(got) ? got : [];
    errors.hidden = !problems.length;
    errors.textContent = `${problems.length} error${problems.length === 1 ? "" : "s"}`;
  };

  onNav(id, (url, loading) => {
    page.url = url;
    if (!home) input.value = url;
    q(".load").hidden = !loading;
    q(".address i").innerHTML = url.startsWith("https:") ? LOCK : I.globe;
    clearTimeout(timer);
    if (loading) errors.hidden = true;
    else {
      state.settings.recentPages = [url, ...state.settings.recentPages.filter((u) => u !== url)].slice(0, 6);
      save();
      dispatchEvent(new CustomEvent("page-loaded", { detail: id }));
      timer = window.setTimeout(check, 1200); // errors often come from scripts that run after load
    }
    moved(url.replace(/^https?:\/\//, "").split("/")[0]);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void go(input.value);
    if (e.key === "Escape" && made) showStart(false);
  });
  input.addEventListener("focus", () => input.select());
  el.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((b) => b.addEventListener("click", () => {
    if (!made) return void (home && drawStart());
    if (home) showStart(false);
    void invoke("browser_nav", { id, action: b.dataset.nav });
  }));
  el.querySelectorAll<HTMLButtonElement>("[data-do]").forEach((b) => b.addEventListener("click", () => {
    const what = b.dataset.do;
    if (what === "device") { device = (device + 1) % DEVICES.length; sized(); }
    if (what === "home") showStart(!home || !made);
    if (what === "ask" && page.url) ui.reference(page.url);
    if (what === "errors") dispatchEvent(new CustomEvent("draft", { detail: `The page at ${page.url} logs these errors. Find the cause and fix it:\n\n${problems.map((p) => "- " + p).join("\n")}` }));
  }));
  start.addEventListener("click", (e) => {
    const url = (e.target as HTMLElement).closest<HTMLElement>("[data-url]")?.dataset.url;
    if (url) void go(url);
  });
  const observer = new ResizeObserver(sync);
  observer.observe(frame);

  const page: Web = {
    url: "", go, sync,
    focus: () => { if (home) { input.focus(); void drawStart(); } },
    destroy: () => { observer.disconnect(); clearTimeout(timer); void invoke("browser_close", { id }); },
  };
  sized();
  const to = first || state.settings.homepage;
  if (to) void go(to);
  else { showStart(true); input.focus(); }
  return page;
}
