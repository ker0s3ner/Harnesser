// Side-by-side panes: chat, terminal, browser, iOS Simulator, HTML preview.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke, offPty, onNav, onPty, uid } from "./api";
import { esc } from "./md";
import { env } from "./state";

export type Pane = {
  id: string; type: "chat" | "terminal" | "browser" | "sim" | "preview"; el: HTMLElement; body: HTMLElement;
  title: HTMLElement; chat?: string; close(): void; sync?(): void; focus?(): void;
};

const MAX = 4;
export const panes: Pane[] = [];
export let focused: Pane | null = null;
const root = () => document.getElementById("panes")!;
let onChange = () => {};
export const onPaneChange = (fn: () => void) => (onChange = fn);

export function focusPane(p: Pane) {
  focused = p;
  for (const x of panes) x.el.classList.toggle("focused", x === p && panes.length > 1);
  onChange();
}

export function syncPanes() { for (const p of panes) p.sync?.(); }

export function closePane(p: Pane) {
  if (panes.length === 1) return;
  const i = panes.indexOf(p);
  p.close();
  p.el.remove();
  panes.splice(i, 1);
  focusPane(panes[Math.max(0, i - 1)]);
  syncPanes();
}

export function makePane(type: Pane["type"], title: string): Pane | null {
  if (panes.length >= MAX) return null;
  const el = document.createElement("section");
  el.className = `pane ${type}`;
  el.innerHTML = `<div class="grip"></div><header data-tauri-drag-region><span class="title">${esc(title)}</span>
    <span class="tools">
      <button data-open="chat" title="Chat beside (⌘\\)">✦</button>
      <button data-open="terminal" title="Terminal (⌘J)">❯_</button>
      <button data-open="browser" title="Browser (⌘B)">◎</button>
      ${env.os === "macos" ? '<button data-open="sim" title="iOS Simulator">▯</button>' : ""}
      <button data-close title="Close pane (⌘W)">✕</button>
    </span></header><div class="body"></div>`;
  const pane: Pane = { id: uid(), type, el, body: el.querySelector(".body")!, title: el.querySelector(".title")!, close: () => {} };
  const at = focused ? panes.indexOf(focused) + 1 : panes.length;
  panes.splice(at, 0, pane);
  root().insertBefore(el, panes[at + 1]?.el ?? null);
  el.addEventListener("mousedown", () => focusPane(pane));
  el.addEventListener("focusin", () => focusPane(pane));
  el.querySelector("[data-close]")!.addEventListener("click", (e) => { e.stopPropagation(); closePane(pane); });
  el.querySelector(".grip")!.addEventListener("mousedown", (e) => drag(e as MouseEvent, pane));
  return pane;
}

/** Drag the left edge of a pane to resize it against its neighbour. */
function drag(start: MouseEvent, pane: Pane) {
  const left = panes[panes.indexOf(pane) - 1];
  if (!left) return;
  start.preventDefault();
  const a = left.el.offsetWidth, b = pane.el.offsetWidth;
  for (const p of panes) p.el.style.flex = `${p.el.offsetWidth} 1 0`;
  document.body.classList.add("dragging");
  const move = (e: MouseEvent) => {
    const d = Math.max(260 - a, Math.min(b - 260, e.clientX - start.clientX));
    left.el.style.flex = `${a + d} 1 0`;
    pane.el.style.flex = `${b - d} 1 0`;
    syncPanes();
  };
  const up = () => {
    document.body.classList.remove("dragging");
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    syncPanes();
  };
  document.body.classList.add("dragging");
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
}

export function openTerminal(cwd: string) {
  const p = makePane("terminal", "Terminal");
  if (!p) return;
  const css = getComputedStyle(document.body);
  const term = new Terminal({
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: 13, cursorBlink: true, scrollback: 5000,
    theme: { background: css.getPropertyValue("--bg").trim(), foreground: css.getPropertyValue("--text").trim(),
             cursor: css.getPropertyValue("--accent").trim(), selectionBackground: "#88888855" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(p.body);
  fit.fit();
  let alive = false;
  const start = () => {
    alive = true;
    invoke("pty_open", { id: p.id, cwd, cols: term.cols, rows: term.rows }).catch((e) => term.write(String(e)));
  };
  onPty(p.id, (data) => {
    if (data) term.write(data);
    else { alive = false; term.write("\r\n\x1b[2m[shell exited — press enter to restart]\x1b[0m\r\n"); }
  });
  term.onData((data) => {
    if (alive) invoke("pty_write", { id: p.id, data });
    else if (data === "\r") { invoke("pty_close", { id: p.id }); start(); }
  });
  term.onResize(({ cols, rows }) => invoke("pty_resize", { id: p.id, cols, rows }));
  const observer = new ResizeObserver(() => fit.fit());
  observer.observe(p.body);
  p.title.textContent = `Terminal — ${cwd.replace(env.home, "~")}`;
  p.close = () => { observer.disconnect(); offPty(p.id); invoke("pty_close", { id: p.id }); term.dispose(); };
  p.focus = () => term.focus();
  start();
  focusPane(p);
  syncPanes();
  term.focus();
}

export function normalise(input: string): string {
  const s = input.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(s)) return "http://" + s;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(s)) return "https://" + s;
  return "https://duckduckgo.com/?q=" + encodeURIComponent(s);
}

export function openBrowser(url = "") {
  const existing = panes.find((x) => x.type === "browser");
  if (existing && url) { invoke("browser_nav", { id: existing.id, action: "go", url: normalise(url) }); return; }
  const p = makePane("browser", "Browser");
  if (!p) return;
  p.body.innerHTML = `<div class="bar"><button data-nav="back">‹</button><button data-nav="forward">›</button>
    <button data-nav="reload">⟳</button><input placeholder="Search or enter a URL (localhost:3000 works)" spellcheck="false" /></div>
    <div class="view"><div class="hint">Type an address above.</div></div>`;
  const input = p.body.querySelector("input")!, view = p.body.querySelector<HTMLElement>(".view")!;
  let open = false, opening = false;
  const rect = () => { const r = view.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  // the page is a native webview above the interface, so hide it while a dialog is up
  p.sync = () => { if (open) invoke("browser_bounds", { id: p.id, ...rect(), visible: document.getElementById("modal")!.hidden }); };
  const go = async (to: string) => {
    if (!to.trim() || opening) return;
    const target = normalise(to);
    input.value = target;
    if (open) await invoke("browser_nav", { id: p.id, action: "go", url: target });
    else {
      opening = true;
      try { await invoke("browser_open", { id: p.id, url: target, ...rect() }); open = true; view.innerHTML = ""; }
      catch (e) { view.innerHTML = `<div class="hint">${esc(String(e))}</div>`; }
      opening = false;
    }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(input.value); });
  p.body.querySelectorAll<HTMLButtonElement>("[data-nav]").forEach((b) =>
    b.addEventListener("click", () => open && invoke("browser_nav", { id: p.id, action: b.dataset.nav })));
  onNav(p.id, (u) => { input.value = u; p.title.textContent = u.replace(/^https?:\/\//, "").split("/")[0]; });
  const observer = new ResizeObserver(() => p.sync!());
  observer.observe(view);
  p.close = () => { observer.disconnect(); invoke("browser_close", { id: p.id }); };
  focusPane(p);
  syncPanes();
  if (url) go(url); else input.focus();
}

type Device = { udid: string; name: string; runtime: string; booted: boolean };

export async function openSim() {
  if (panes.some((x) => x.type === "sim")) return;
  const p = makePane("sim", "iOS Simulator");
  if (!p) return;
  p.body.innerHTML = `<div class="bar"><select></select><button data-a="boot">Boot</button><button data-a="window" title="Tap and type in the Simulator window">Open window</button>
    <button data-a="dark">☾</button><button data-a="light">☀</button></div>
    <div class="bar"><input placeholder="Open a link on the device (https://… or myapp://…)" spellcheck="false" /></div>
    <div class="view"><div class="hint">Looking for simulators…</div></div>`;
  focusPane(p);
  syncPanes();
  const select = p.body.querySelector("select")!, view = p.body.querySelector<HTMLElement>(".view")!;
  const input = p.body.querySelector("input")!;
  let devices: Device[] = [], timer = 0, closed = false;
  const hint = (t: string) => (view.innerHTML = `<div class="hint">${esc(t)}</div>`);
  const tick = async () => {
    if (closed) return;
    const d = devices.find((x) => x.udid === select.value);
    if (d?.booted && !document.hidden) {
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
  p.body.querySelectorAll<HTMLButtonElement>("[data-a]").forEach((b) => b.addEventListener("click", async () => {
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
  p.close = () => { closed = true; clearTimeout(timer); };
  await refresh();
  tick();
}

/** HTML from a reply, run in a sandboxed frame with no access to the app. */
export function openPreview(html: string) {
  let p = panes.find((x) => x.type === "preview") ?? null;
  if (!p) p = makePane("preview", "Preview");
  if (!p) return;
  p.body.innerHTML = "";
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.srcdoc = html;
  p.body.appendChild(frame);
  focusPane(p);
  syncPanes();
}
