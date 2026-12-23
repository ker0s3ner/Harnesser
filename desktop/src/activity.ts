// The activity panel: environment, connectors and changes. A column when the side panel is closed, a popover when it's open.
import { invoke } from "./api";
import { git } from "./chat";
import { I } from "./icons";
import { esc } from "./md";
import { ask, overlaysChanged } from "./menu";
import { changes, close, current, openTerminal, panel, open as openTab } from "./panel";
import { editNodes, env, nodes, save, shortPath, state, ui } from "./state";

type Connector = { name: string; ok: boolean; auth: boolean };
let connectors: Connector[] | null = null, loading = false, failed = "", all = false, remote = "";
export const activity = { open: false };

const box = () => document.getElementById("activity")!;

export function toggleActivity(open = !activity.open) {
  activity.open = open;
  draw();
}

async function loadConnectors() {
  if (loading || !env.bins.includes("claude")) return;
  loading = true;
  failed = "";
  try {
    const out = await invoke<string>("proc_capture", { bin: "claude", args: ["mcp", "list"] });
    connectors = out.split("\n").map((l) => /^(.+?): .*? - (.*)$/.exec(l)).filter(Boolean)
      .map((m) => ({ name: m![1], ok: /connected|✓|✔/i.test(m![2]) && !/fail|not/i.test(m![2]), auth: /auth/i.test(m![2]) }));
  } catch (e) { failed = String(e).slice(0, 120); }
  loading = false;
  draw();
}

export async function editInstructions() {
  const chat = current(), node = nodes[chat.node];
  const text = await ask(node ? `Instructions for ${node.name}` : "Standing instructions (every chat)",
    node ? node.instructions ?? "" : state.settings.instructions, true, "What should assistants always know or do here?");
  if (text === null) return;
  if (node) await editNodes((n) => { if (n[node.id]) n[node.id].instructions = text.slice(0, 8000); });
  else { state.settings.instructions = text.slice(0, 8000); save(); }
  draw();
}

export async function draw() {
  const el = box();
  document.body.classList.toggle("activity-docked", activity.open && !panel.open);
  el.hidden = !activity.open;
  el.classList.toggle("overlay", activity.open && panel.open);
  overlaysChanged();
  if (!activity.open) return;
  if (connectors === null && !failed) loadConnectors();
  const chat = current();
  const list = connectors ?? [];
  const shown = all ? list : list.slice(0, 3);
  const row = (icon: string, label: string, action = "", extra = "") =>
    `<div class="row" data-r="${extra}">${icon}<span>${label}</span>${action}</div>`;
  el.innerHTML = `<h4>Environment</h4>
    ${row(I.laptop, "Local")}
    ${row(I.folder, `${esc(chat.cwd.split(/[/\\]/).pop() || "/")} <small>${esc(shortPath(chat.cwd.replace(/[/\\][^/\\]*$/, "")))}</small>`, "", "folder")}
    <div class="row" data-r="branch" hidden>${I.branch}<span></span></div>
    ${row(I.note, "Instructions", `<em>${(nodes[chat.node]?.instructions ?? state.settings.instructions) ? "Edit" : "Add"}</em>`, "instructions")}
    ${row(I.memory, "Memory", "", "memory")}
    ${env.bins.includes("claude") ? row(I.remote, "Remote Control", `<button class="switch ${remote ? "on" : ""}" data-r="remote" title="Runs “claude remote-control” in a terminal tab"></button>`) : ""}
    <h4>Connectors</h4>
    ${loading && !connectors ? '<p class="none">Checking…</p>' : failed ? `<p class="none">Couldn't list them. <button data-r="reload">Retry</button></p>`
      : shown.map((c) => `<div class="row"><b class="letter">${esc(c.name.replace(/^(plugin:|claude\.ai )/, "")[0]?.toUpperCase() ?? "?")}</b><span>${esc(c.name.replace(/^plugin:[^:]+:/, ""))}</span>
          ${c.ok ? '<em class="good">Connected</em>' : `<button class="warn" data-r="connect">${c.auth ? "Connect" : "Reconnect"}</button>`}</div>`).join("") || '<p class="none">No connectors found.</p>'}
    ${list.length > 3 ? `<button class="more" data-r="more">${all ? "Show less" : "Show more"}</button>` : ""}
    <div class="changes" hidden><h4>Changes</h4><div class="row">${I.changes}<span></span><button class="primary soft" data-r="pr">Create PR</button></div></div>`;
  el.querySelectorAll<HTMLElement>("[data-r]").forEach((x) => x.addEventListener("click", async (e) => {
    e.stopPropagation();
    const r = x.dataset.r;
    if (r === "folder") { navigator.clipboard.writeText(chat.cwd); }
    if (r === "instructions") editInstructions();
    if (r === "memory") ui.prefs("memory");
    if (r === "more") { all = !all; draw(); }
    if (r === "reload") { failed = ""; loadConnectors(); draw(); }
    if (r === "connect") openTerminal(chat.cwd, "claude /mcp");
    if (r === "remote") {
      const tab = panel.tabs.find((t) => t.id === remote);
      if (tab) { close(tab); remote = ""; }
      else remote = openTerminal(chat.cwd, "claude remote-control").id;
      draw();
    }
  }));
  if (remote && !panel.tabs.some((t) => t.id === remote)) remote = "";

  const top = await git(chat.cwd, "rev-parse", "--show-toplevel").then((s) => s.trim()).catch(() => "");
  if (!top) return;
  const branch = await git(top, "rev-parse", "--abbrev-ref", "HEAD").then((s) => s.trim()).catch(() => "");
  const branchRow = el.querySelector<HTMLElement>('[data-r="branch"]');
  if (branch && branchRow) { branchRow.hidden = false; branchRow.querySelector("span")!.textContent = branch; }
  const files = await changes(top);
  const section = el.querySelector<HTMLElement>(".changes");
  if (!section) return;
  section.hidden = false;
  const span = section.querySelector("span")!;
  span.innerHTML = `<b class="plus">+${files.reduce((n, f) => n + f.add, 0).toLocaleString()}</b> <b class="minus">−${files.reduce((n, f) => n + f.del, 0).toLocaleString()}</b> <small>${files.length} files</small>`;
  span.addEventListener("click", () => openTab("changes"));
  const pr = section.querySelector<HTMLButtonElement>("button")!;
  const origin = await git(top, "remote", "get-url", "origin").then((s) => s.trim()).catch(() => "");
  const repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(origin)?.[1];
  pr.hidden = !repo;
  if (repo && /^(main|master)$/.test(branch)) pr.textContent = "Open repo";
  pr.addEventListener("click", (e) => {
    e.stopPropagation();
    ui.browser(/^(main|master)$/.test(branch) ? `https://github.com/${repo}` : `https://github.com/${repo}/compare/${encodeURIComponent(branch)}?expand=1`);
  });
}
