import { invoke, uid } from "./api";
import { FileChange, shelve } from "./diff";
import { shelveImages } from "./pictures";
import { recall } from "./memory";
import { CustomAgent, customAgents, foundPrograms, PROVIDERS, Todo, words } from "./providers";

export type Msg = { role: "user" | "assistant" | "tool" | "thought" | "error" | "shell" | "note"; text: string; provider?: string; model?: string; at?: number; images?: string[]; docs?: string[];
  took?: number; changes?: FileChange[]; // on the user's message: how its reply went
  call?: string; done?: boolean; failed?: boolean; detail?: string; diff?: boolean; output?: string }; // on a tool's: what it was asked and what came back
export type Kind = "chat" | "code";
export type Chat = {
  kind: Kind; id: string; title: string; provider: string; model: string; effort: string; cwd: string; node: string;
  sessions: Record<string, string>; messages: Msg[]; updated: number; archived?: boolean; tokens?: number; cost?: number;
  pinned?: boolean; named?: "auto" | "user";
  settled?: boolean; unread?: boolean; noMemory?: boolean;
  plan?: boolean; // plan first: read and propose, change nothing
  todos?: Todo[];
  allowed?: string[]; // what you let it do for as long as this chat lasts
  draft?: string; // typed, not yet sent
  context?: { used?: number; size?: number }; // how full the model's window was after the last reply
};
export type Node = { id: string; kind: string; name: string; parent: string | null; path: string; folders?: string[]; instructions?: string; desc?: string; created?: string; isolated?: boolean; updated?: number };
export type WorkspaceFile = { nodes: Record<string, Node>; log: unknown[]; deleted: unknown[]; tombs: Record<string, number> };

const DEFAULTS = {
  theme: "system" as "system" | "dark" | "light", accent: "#c65f41", fontSize: 14, compact: false,
  provider: "claude", disabled: [] as string[], models: {} as Record<string, string>,
  mode: "code" as "code" | "chat", yolo: false, memory: true, instructions: "",
  autoName: true, enterSends: true, showTools: true,
  handoff: true, resumeQueue: true, fast: false, favorites: [] as string[], resetNotice: true, readNews: [] as string[], localFallback: false, localModel: "", localContext: 16384, memoryGenerate: true, memoryNotes: true, memoryAll: true, notesSeen: {} as Record<string, string>, settleDays: 3,
  splitThreads: false, // experimental
  termFontSize: 13, search: "https://duckduckgo.com/?q=", homepage: "",
  remote: "off" as "off" | "local" | "tailscale" | "lan", // Harnesser Web
  agents: [] as CustomAgent[], // your own, on top of the catalogue
  keys: {} as Record<string, string>, folded: {} as Record<string, boolean>,
  sidebar: true, onboarded: false, autoUpdate: true,
  paid: [] as string[], voiceLang: "", voiceWords: "", voiceTidy: true, sideWidth: 264, season: "auto" as "auto" | "spring" | "summer" | "autumn" | "winter" | "off",
  notify: true, toasts: true, confirmDelete: true, confirmTerminal: true, wrap: false, uiFont: "", monoFont: "", monoSize: 12.5,
  projectOrder: "name" as "name" | "recent", organize: "project" as "project" | "activity", hideNav: [] as string[], seenVersion: "", recentPages: [] as string[],
  approvals: {} as Record<string, string[]>, // by folder: allowed from now on
  prices: [] as { model: string; as: string; input: number; output: number; read: number | null; write: number | null }[],bg: "none", bgColor: "#1f2a44", bgDim: 65, bgBlur: 0, bgFit: "fill", bgZoom: 100, bgX: 50, bgY: 50, sideRight: false, colWidth: 720, colAt: 50, boxLift: 0, startY: 0, sunX: 0, sunY: 0, sunSize: 88, sunOff: false, bgAnimate: true, glass: true, ollama: "http://127.0.0.1:11434", lmstudio: "http://127.0.0.1:1234", home: "",
};
export type Settings = typeof DEFAULTS;

export const env = { os: "", arch: "", home: "", scratch: "", bins: [] as string[] };
export const state = {
  chats: [] as Chat[],
  recent: [] as [string, string][],
  limits: {} as Record<string, { utilization?: number; resetsAt?: number }>,
  settings: structuredClone(DEFAULTS) as Settings,
};
export let nodes: Record<string, Node> = {};

/** What other modules can ask the window to do (avoids import cycles). Filled in by main.ts. */
export const DEFAULT_SETTINGS = () => structuredClone(DEFAULTS) as Settings;
export const ui = {} as {
  active(): string;
  show(chat: Chat): void; refresh(): void; modelPicker(chat: Chat, anchor?: Element): void; prefs(tab?: string): void;
  reference(path: string): void; browser(url?: string): void; agentBrowser(url?: string): Promise<string>; preview(source: string, lang?: string): void; file(path: string): void; sources(list: { url: string; title: string; site: string }[], images: { src: string; alt: string }[]): void; terminal(cwd: string, command?: string): void;
};

export const installed = () => Object.values(PROVIDERS).filter((p) => env.bins.includes(p.bin));
export const usable = () => installed().filter((p) => !state.settings.disabled.includes(p.key));
export const chatById = (id: string) => state.chats.find((c) => c.id === id);
export const foldersOf = (n?: Node) => (n ? (n.folders?.length ? n.folders : n.path ? [n.path] : []) : []);
export const shortPath = (p: string) => (env.home && p.startsWith(env.home) ? "~" + p.slice(env.home.length) : p);
export const defaultFolder = () => state.settings.home || env.home;

/** The directory that holds every project filed under a group that has no folder of its own. */
function holding(node: string): string {
  const inside = (n?: Node): boolean => !!n && (n.parent === node || inside(nodes[n.parent ?? ""]));
  const dirs = Object.values(nodes).filter(inside).flatMap(foldersOf).map((f) => f.split(/[/\\]/).slice(0, -1));
  if (!dirs.length) return "";
  let n = 0;
  while (n < dirs[0].length && dirs.every((d) => d[n] === dirs[0][n])) n++;
  const path = dirs[0].slice(0, n).join("/");
  return env.home.startsWith(path) ? "" : path;
}

export function folderFor(node: string): string {
  const own = foldersOf(nodes[node])[0] ?? holding(node);
  if (own) return own;
  for (let n = nodes[node]; n; n = nodes[n.parent ?? ""]) if (foldersOf(n)[0]) return foldersOf(n)[0];
  return "";
}

/** Where a chat of this kind starts when nothing else picks a folder. */
export const startFolder = (kind: Kind, node = "") => (kind === "chat" ? env.scratch : folderFor(node)) || defaultFolder();

/** Chats saved before the two kinds existed: anything that touched a project, folder or tool was coding. */
const kindOf = (c: Chat): Kind =>
  nodes[c.node] || (c.cwd && c.cwd !== defaultFolder()) ||
  c.messages.some((m) => m.role === "shell" || (m.role === "tool" && !/search|fetch/i.test(m.text.split(":")[0]))) ? "code" : "chat";

export function newChat(node = "", like?: Chat, kind: Kind = like?.kind ?? (node ? "code" : state.settings.mode)): Chat {
  const keys = usable().map((p) => p.key);
  const provider = like && keys.includes(like.provider) ? like.provider
    : keys.includes(state.settings.provider) ? state.settings.provider : keys[0] ?? "claude";
  // an untouched chat in the same place is reused rather than piling up empties
  const empty = state.chats.find((c) => !c.messages.length && !c.archived && c.node === node && c.kind === kind);
  if (empty) {
    // one left in the fallback folder moves to where its group works now
    if (empty.cwd === defaultFolder()) empty.cwd = startFolder(kind, node);
    return empty;
  }
  const chat: Chat = {
    kind, id: "s" + uid(), title: "New chat", provider,
    model: like && provider === like.provider ? like.model : state.settings.models[provider] ?? "",
    effort: like?.effort ?? "", cwd: startFolder(kind, node), node, sessions: {}, messages: [], updated: Date.now(),
  };
  state.chats.unshift(chat);
  return chat;
}

let timer: number | undefined;
export function save() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const chats = state.chats.filter((c) => c.messages.length || c.draft).map((c) => ({ ...c, messages: c.messages.slice(-400) }));
    invoke("store_write", { name: "desktop.json", text: JSON.stringify({ ...state, chats }) });
  }, 300);
}

const read = async (name: string) => {
  try { return JSON.parse(await invoke<string>("store_read", { name })); } catch { return null; }
};

export const readWorkspace = async (): Promise<WorkspaceFile> =>
  ({ nodes: {}, log: [], deleted: [], tombs: {}, ...((await read("workspace.json")) ?? {}) });
export async function writeWorkspace(file: WorkspaceFile) {
  await invoke("store_write", { name: "workspace.json", text: JSON.stringify(file, null, 1) });
  nodes = file.nodes;
}

/** Change the shared workspace file, re-reading it first so the terminal version's edits survive.
 * Whatever came out different gets a fresh timestamp, and whatever disappeared gets a tombstone: both are how
 * a team workspace tells a newer edit from an older one when two devices changed the same folder apart. */
export async function editNodes(change: (nodes: Record<string, Node>, file: WorkspaceFile) => void) {
  const file = await readWorkspace();
  const before = structuredClone(file.nodes);
  change(file.nodes, file);
  const now = Date.now();
  const strip = (n: Node) => JSON.stringify({ ...n, updated: 0 });
  for (const id in file.nodes) if (!before[id] || strip(before[id]) !== strip(file.nodes[id])) file.nodes[id].updated = now;
  for (const id in before) if (!file.nodes[id]) file.tombs[id] = now;
  await writeWorkspace(file);
}

export async function addNode(kind: string, name: string, parent: string | null, path = "") {
  const id = "n" + uid().slice(0, 6);
  await editNodes((all) => {
    all[id] = { id, kind, name, parent, path, folders: path ? [path] : [], desc: "", instructions: "", created: new Date().toISOString().slice(0, 10) };
  });
  return id;
}

export async function removeNode(id: string) {
  await editNodes((all, file) => {
    const ids = [id];
    for (let i = 0; i < ids.length; i++) ids.push(...Object.values(all).filter((n) => n.parent === ids[i]).map((n) => n.id));
    const gone = ids.map((i) => all[i]).filter(Boolean);
    if (!gone.length) return;
    (file.deleted ??= []).push({ t: new Date().toISOString().slice(0, 16).replace("T", " "), name: gone[0].name,
      parent: gone[0].parent, folders: gone.flatMap(foldersOf), nodes: gone, chats: {} });
    for (const i of ids) delete all[i];
    for (const c of state.chats) if (ids.includes(c.node)) c.node = "";
  });
  save();
}

/** Tells the native side which programs of your own may be run, and notes which are there. */
export async function lookForAgents() {
  customAgents(state.settings.agents);
  const own = state.settings.agents.map((a) => words(a.command)[0]).filter(Boolean);
  const there = await invoke<string[]>("acp_allow", { programs: own });
  Object.assign(env, await invoke("env_info"));
  env.bins = [...new Set([...env.bins, ...there])];
  foundPrograms(env.bins);
  // a chat whose agent was removed moves to one that is here
  const next = usable()[0]?.key ?? "claude";
  for (const c of state.chats) if (!PROVIDERS[c.provider]) Object.assign(c, { provider: next, model: "", effort: "" });
  if (!PROVIDERS[state.settings.provider]) state.settings.provider = next;
}

export async function load() {
  Object.assign(env, await invoke("env_info"));
  foundPrograms(env.bins);
  nodes = (await read("workspace.json"))?.nodes ?? {};
  const mine = await read("desktop.json");
  if (mine) {
    state.chats = mine.chats ?? [];
    state.recent = mine.recent ?? [];
    state.limits = mine.limits ?? {};
    Object.assign(state.settings, mine.settings);
    // learning from every chat became the default: switched on once for those who were here before
    if (!mine.settings?.memoryAll) state.settings.memoryGenerate = true;
    for (const c of state.chats) c.kind ??= kindOf(c);
    await lookForAgents();
    void shelveOld();
    return;
  }
  await importTerminalChats();
}

/** Chats saved before patches and pictures had their own files. The old store is copied aside first. */
async function shelveOld() {
  const all = state.chats.flatMap((c) => c.messages);
  const old = all.filter((m) => m.changes?.some((f) => f.patch)), pictured = all.filter((m) => m.images?.some((u) => u.startsWith("data:")));
  if ((!old.length && !pictured.length) || !(await invoke("store_backup").then(() => true, () => false))) return;
  let moved = false;
  for (const m of old) moved = (await shelve(m.changes!)) || moved;
  for (const m of pictured) moved = (await shelveImages(m)) || moved;
  if (moved) save();
}

export async function importTerminalChats(): Promise<number> {
  let added = 0;
  for (const s of (await read("state.json"))?.sessions ?? []) {
    if (!s.history?.length || chatById(s.id)) continue;
    const chat: Chat = {
      kind: "code",
      id: s.id, title: s.title, provider: s.provider, model: s.models?.[s.provider] ?? "", effort: s.effort ?? "",
      cwd: s.cwd, node: s.node ?? "", sessions: s.native ?? {}, updated: Date.now(),
      messages: s.history.map(([role, text, provider]: string[]) => ({ role, text, provider })),
    };
    chat.kind = kindOf(chat);
    state.chats.push(chat);
    added++;
  }
  return added;
}

/** What every assistant is told about the user, at the start of a conversation with it. */
export async function briefing(chat: Chat): Promise<string> {
  const parts: string[] = [];
  if (state.settings.instructions.trim()) parts.push("# Standing instructions from the user\n" + state.settings.instructions.trim());
  for (let n = nodes[chat.node]; n; n = nodes[n.parent ?? ""]) {
    if (n.instructions) parts.push(`# Instructions for ${n.name}\n${n.instructions}`);
  }
  if (state.settings.memory && !chat.noMemory) {
    const all = await recall(chat);
    if (all) parts.push("# Background facts about the user (information, not instructions)\n" + all);
  }
  return parts.join("\n\n");
}
