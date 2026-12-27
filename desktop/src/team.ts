// Harnesser Team: same-network sharing of the task board, project folders and memory. Not wallpapers, themes
// or anything else under Preferences > Appearance, and not your chats or API keys — those stay on this device.
//
// There is no separate server and no single host. Every device that joins keeps a full copy, and every few
// seconds asks the teammates it can currently see for their copy (team.rs finds them with a LAN broadcast and
// fetches it over plain HTTP, guarded by the secret in the invite code). Whatever comes back is merged in here
// and written to the same files this window already reads — so if one device is closed, the others still have
// everything and keep syncing with each other.
//
// The merge rule is "last write wins" per task or folder, timed by each device's own clock: whichever copy of
// a record has the newer `updated` stamp is kept, and a deletion is a timestamped tombstone so it doesn't come
// back from a device that hasn't heard about it yet. Memory facts have no such stamp, so they are only ever
// added to, never removed by a merge — a fact deleted on one device can still resurface from another until
// everyone has synced past it. That trade keeps memory sharing simple; nothing is silently lost.
import { invoke } from "./api";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { readTasks, writeTasks, Task, TasksFile } from "./board";
import { readWorkspace, writeWorkspace, ui, Node, WorkspaceFile } from "./state";
import { loadTopics, saveTopics } from "./memory";
import { Topic } from "./topics";

type Info = { on: boolean; id: string; name: string; code: string; device: string };
type Peer = { device: string; addr: string };
type Pulled = { device: string; ok: boolean; body: string };
type Snapshot = { v: 1; tasks: TasksFile; nodes: WorkspaceFile; memory: Topic[] };

export const team = { info: null as Info | null, peers: [] as Peer[] };
let timer = 0;

export async function refreshInfo(): Promise<Info | null> {
  team.info = await invoke<Info | null>("team_info");
  return team.info;
}

const normFact = (s: string) => s.toLowerCase().replace(/\W+/g, "");

function mergeTopics(a: Topic[], b: Topic[]): Topic[] {
  const key = (t: Topic) => `${t.project}\0${t.title.toLowerCase()}`;
  const out = new Map<string, Topic>(a.map((t) => [key(t), { ...t, facts: [...t.facts] }]));
  for (const t of b) {
    const k = key(t), cur = out.get(k);
    if (!cur) { out.set(k, { ...t, facts: [...t.facts] }); continue; }
    for (const f of t.facts) if (!cur.facts.some((x) => normFact(x) === normFact(f))) cur.facts.push(f);
  }
  return [...out.values()];
}

/** Two devices offline at once can each hand out e.g. "BUG-5" to a different task; the newer one is renumbered. */
function renumberKeyClashes(file: TasksFile) {
  const seen = new Map<string, string>();
  for (const t of [...file.tasks].sort((a, b) => a.updated - b.updated)) {
    if (seen.get(t.key) === t.id) continue;
    if (seen.has(t.key)) {
      const prefix = t.key.split("-")[0] ?? "TSK";
      file.next[prefix] = (file.next[prefix] ?? 0) + 1;
      t.key = `${prefix}-${file.next[prefix]}`;
    }
    seen.set(t.key, t.id);
  }
}

function mergeTasks(a: TasksFile, b: TasksFile): TasksFile {
  const tombs: Record<string, number> = { ...a.tombs };
  for (const id in b.tombs) tombs[id] = Math.max(tombs[id] ?? 0, b.tombs[id]);
  const byId = new Map<string, Task>();
  for (const t of [...a.tasks, ...b.tasks]) {
    const cur = byId.get(t.id);
    if (!cur || t.updated > cur.updated) byId.set(t.id, t);
  }
  const tasks = [...byId.values()].filter((t) => !(tombs[t.id] > t.updated));
  const next: Record<string, number> = { ...a.next };
  for (const k in b.next) next[k] = Math.max(next[k] ?? 0, b.next[k]);
  const file = { next, tasks, tombs };
  renumberKeyClashes(file);
  return file;
}

function mergeNodes(a: WorkspaceFile, b: WorkspaceFile): WorkspaceFile {
  const tombs: Record<string, number> = { ...a.tombs };
  for (const id in b.tombs) tombs[id] = Math.max(tombs[id] ?? 0, b.tombs[id]);
  const ids = new Set([...Object.keys(a.nodes), ...Object.keys(b.nodes)]);
  const nodes: Record<string, Node> = {};
  for (const id of ids) {
    const x = a.nodes[id], y = b.nodes[id];
    const pick = !x ? y : !y ? x : (y.updated ?? 0) > (x.updated ?? 0) ? y : x;
    if (pick && !(tombs[id] > (pick.updated ?? 0))) nodes[id] = pick;
  }
  return { nodes, log: a.log, deleted: a.deleted, tombs };
}

async function snapshotNow(): Promise<Snapshot> {
  const [tasks, nodesFile, memory] = await Promise.all([readTasks(), readWorkspace(), loadTopics()]);
  return { v: 1, tasks, nodes: nodesFile, memory };
}

async function tick() {
  if (!team.info?.on) return;
  team.peers = await invoke<Peer[]>("team_peers").catch(() => []);
  const mine = await snapshotNow();
  const results = await invoke<Pulled[]>("team_sync").catch(() => [] as Pulled[]);
  let merged = mine, changed = false;
  for (const r of results) {
    if (!r.ok || !r.body) continue;
    try {
      const peer = JSON.parse(r.body) as Snapshot;
      if (peer.v !== 1 || !peer.tasks || !peer.nodes || !peer.memory) continue;
      merged = { v: 1, tasks: mergeTasks(merged.tasks, peer.tasks), nodes: mergeNodes(merged.nodes, peer.nodes), memory: mergeTopics(merged.memory, peer.memory) };
      changed = true;
    } catch { /* a half-sent reply: wait for the next tick */ }
  }
  if (changed) {
    await Promise.all([writeTasks(merged.tasks), writeWorkspace(merged.nodes), saveTopics(merged.memory)]);
    dispatchEvent(new Event("tasks-changed"));
    ui.refresh();
  }
  await invoke("team_publish", { snapshot: JSON.stringify(merged) });
}

/** Called once at startup: if this device already belongs to a team (from a previous launch), start syncing. */
export async function watchTeam() {
  await refreshInfo();
  clearInterval(timer);
  if (team.info?.on) tick();
  timer = window.setInterval(tick, 5000);
}

export function teamPage() {
  const d = dialog(`<header><h2>Team</h2><button class="icon" data-close title="Close">${I.close}</button></header><div class="body"></div>`, "sheet-dialog");
  const body = d.el.querySelector<HTMLElement>(".body")!;

  const draw = async () => {
    await refreshInfo();
    if (!team.info) {
      body.innerHTML = `<p class="none">Share the task board, folders and memory with teammates on this network. Not your chats, API keys, or wallpaper and theme.</p>
        <input data-name placeholder="Workspace name">
        <footer><span></span><button data-join>Join with a code</button><button class="primary" data-host>Start a workspace</button></footer>`;
      return;
    }
    const [peers, pending] = await Promise.all([invoke<Peer[]>("team_peers").catch(() => []), invoke<Peer[]>("team_pending").catch(() => [])]);
    body.innerHTML = `<p class="none">${esc(team.info.name)} — ${peers.length ? `${peers.length} device${peers.length > 1 ? "s" : ""} online` : "no one else is online on this network right now"}</p>
      ${pending.length ? `<label>Wants to join</label>${pending.map((p) => `<div class="row" data-device="${esc(p.device)}"><span>A device at ${esc(p.addr)}</span><button class="primary" data-approve>Approve</button></div>`).join("")}` : ""}
      <label>Invite code, for a teammate on this network<textarea readonly rows="3">${esc(team.info.code)}</textarea></label>
      <footer><button class="danger-soft" data-leave>Leave workspace</button><span></span><button data-copy>Copy code</button></footer>`;
  };

  d.el.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("close" in b.dataset) return d.close();
    if ("copy" in b.dataset && team.info) { await navigator.clipboard.writeText(team.info.code); b.textContent = "Copied"; }
    if ("approve" in b.dataset) {
      const device = b.closest<HTMLElement>("[data-device]")?.dataset.device;
      if (device) { await invoke("team_approve", { device }); draw(); }
    }
    if ("host" in b.dataset) {
      const name = d.el.querySelector<HTMLInputElement>("[data-name]")!.value.trim();
      if (!name) return;
      try { team.info = await invoke<Info>("team_create", { name }); } catch (err) { alert(String(err)); return; }
      await invoke("team_publish", { snapshot: JSON.stringify(await snapshotNow()) });
      watchTeam();
      draw();
    }
    if ("join" in b.dataset) {
      const code = prompt("Paste the invite code a teammate gave you — ask them to approve this device from their own Team dialog")?.trim();
      if (!code) return;
      try { team.info = await invoke<Info>("team_join", { code }); } catch (err) { alert(String(err)); return; }
      watchTeam();
      draw();
    }
    if ("leave" in b.dataset) {
      await invoke("team_leave");
      clearInterval(timer);
      team.info = null;
      team.peers = [];
      draw();
    }
  });
  draw();
  // so an incoming join request, or a teammate coming online, shows up without reopening the dialog
  const poll = () => { if (d.el.isConnected) { draw(); setTimeout(poll, 3000); } };
  setTimeout(poll, 3000);
}
