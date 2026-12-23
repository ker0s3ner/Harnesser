// Updates for Harnesser itself (from GitHub releases) and for the assistant tools it runs.
import { asset } from "./asset";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "./api";
import { logo } from "./logo";
import { esc } from "./md";
import { dialog } from "./menu";
import { PROVIDERS } from "./providers";

type App = { version: string; notes: string };
type Tool = { key: string; current: string; latest: string };
let app: App | null = null, tools: Tool[] = [];

const count = () => tools.length + (app ? 1 : 0);
const title = () => (tools.length ? `Update ${tools.length} provider${tools.length > 1 ? "s" : ""}${app ? " and Harnesser" : ""}` : "Update Harnesser");

function badge() {
  const b = document.querySelector<HTMLElement>("#updates");
  if (!b) return;
  b.hidden = !count();
  b.title = title();
  b.querySelector("b")!.textContent = String(count());
}

/** Returns a sentence for the About page. Throws if nothing could be checked. */
export async function checkForUpdates(): Promise<string> {
  const [mine, theirs] = await Promise.allSettled([invoke<App | null>("update_check"), invoke<Tool[]>("provider_updates")]);
  if (mine.status === "fulfilled") app = mine.value;
  if (theirs.status === "fulfilled") tools = theirs.value ?? [];
  badge();
  if (count()) return `${title()}: see the arrow in the sidebar`;
  if (mine.status === "rejected") throw mine.reason;
  return "Everything is up to date";
}

export function showUpdates() {
  const rows = [...tools.map((t) => ({ key: t.key, name: PROVIDERS[t.key]?.label ?? t.key, from: t.current, to: t.latest })),
    ...(app ? [{ key: "app", name: "Harnesser", from: "", to: app.version }] : [])];
  const d = dialog(`<header><h2>${title()}?</h2></header>
    <table><tr><th></th><th>Installed</th><th>New</th></tr>${rows.map((r) =>
      `<tr data-row="${r.key}"><td>${r.key === "app" ? '<img src="${asset("mark.png")}" alt="">' : logo(r.key)}${esc(r.name)}</td><td>${esc(r.from)}</td><td>${esc(r.to)}</td></tr>`).join("")}</table>
    <p class="none">${app ? "Harnesser restarts afterwards, which stops anything still running." : "Chats already running keep the old version."}</p>
    <footer><span></span><button data-close>Cancel</button><button class="primary" data-go>Update</button></footer>`, "sheet-dialog");
  d.el.querySelector("[data-close]")!.addEventListener("click", d.close);
  d.el.querySelector<HTMLButtonElement>("[data-go]")!.addEventListener("click", async (e) => {
    const go = e.currentTarget as HTMLButtonElement;
    go.disabled = true;
    go.textContent = "Updating…";
    const cell = (key: string) => d.el.querySelector<HTMLElement>(`[data-row="${key}"] td:last-child`)!;
    let failed = false;
    const why = (text: string) => d.el.querySelector("table")!.insertAdjacentHTML("afterend", `<pre class="why">${esc(text)}</pre>`);
    for (const t of [...tools]) {
      cell(t.key).textContent = "Updating…";
      try { await invoke("provider_update", { key: t.key }); cell(t.key).textContent = "Done"; tools = tools.filter((x) => x !== t); }
      catch (err) { failed = true; cell(t.key).textContent = "Failed"; why(`${PROVIDERS[t.key]?.label ?? t.key}: ${err}`); }
    }
    badge();
    // the app goes last because installing it restarts the window. A tool that would not update doesn't hold it back.
    if (app) {
      cell("app").textContent = "Downloading…";
      const stopListening = await listen<number>("update-progress", ({ payload }) => (cell("app").textContent = payload < 100 ? `Downloading… ${payload}%` : "Installing…"));
      try { await invoke("update_install"); } catch (err) { failed = true; cell("app").textContent = "Failed"; why(`Harnesser: ${err}`); }
      stopListening();
    }
    go.textContent = failed ? "Some failed" : "Done";
  });
}

/** Looks now and every few hours, quietly: being offline is not worth a message. */
export function watchForUpdates(wanted: () => boolean) {
  const look = () => { if (wanted()) checkForUpdates().catch(() => {}); };
  let last = 0;
  const soon = () => { if (Date.now() - last > 20 * 60_000) { last = Date.now(); look(); } };
  soon();
  // a release published while the app is open shows up when you come back to it
  setInterval(soon, 30 * 60_000);
  addEventListener("focus", soon);
}
