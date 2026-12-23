import { invoke, uid } from "./api";
import { PROVIDERS } from "./providers";

export type Msg = { role: "user" | "assistant" | "tool" | "error" | "shell" | "note"; text: string; provider?: string; model?: string; at?: number; images?: string[] };
export type Chat = {
  id: string; title: string; provider: string; model: string; effort: string; cwd: string; node: string;
  sessions: Record<string, string>; messages: Msg[]; updated: number; archived?: boolean; tokens?: number; cost?: number;
  pinned?: boolean; named?: "auto" | "user";
};
export type Node = { id: string; kind: string; name: string; parent: string | null; path: string; folders?: string[]; instructions?: string; desc?: string; created?: string };

const DEFAULTS = {
  theme: "system" as "system" | "dark" | "light", accent: "#c65f41", fontSize: 14, compact: false,
  provider: "claude", disabled: [] as string[], models: {} as Record<string, string>,
  mode: "code" as "code" | "chat", yolo: false, memory: true, instructions: "",
  autoName: true, enterSends: true, showTools: true,
  termFontSize: 13, search: "https://duckduckgo.com/?q=", homepage: "",
  keys: {} as Record<string, string>, folded: {} as Record<string, boolean>,
  sidebar: true, onboarded: false, autoUpdate: true,
  paid: [] as string[], voiceLang: "", voiceWords: "", voiceTidy: true, sideWidth: 264, season: "auto" as "auto" | "spring" | "summer" | "autumn" | "winter" | "off",
  notify: true, toasts: true, confirmDelete: true, confirmTerminal: true, wrap: false, uiFont: "", monoFont: "", monoSize: 12.5,
  projectOrder: "name" as "name" | "recent", hideNav: [] as string[],
  prices: [] as { model: string; as: string; input: number; output: number; read: number | null; write: number | null }[],bg: "none", bgColor: "#1f2a44", bgDim: 65, bgBlur: 0, glass: true, ollama: "http://127.0.0.1:11434", lmstudio: "http://127.0.0.1:1234", home: "",
};
export type Settings = typeof DEFAULTS;

export const env = { os: "", arch: "", home: "", bins: [] as string[] };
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
  browser(url?: string): void; preview(html: string): void; file(path: string): void; sources(list: { url: string; title: string; site: string }[], images: { src: string; alt: string }[]): void; terminal(cwd: string, command?: string): void;
};

export const installed = () => Object.values(PROVIDERS).filter((p) => env.bins.includes(p.bin));
export const usable = () => installed().filter((p) => !state.settings.disabled.includes(p.key));
export const chatById = (id: string) => state.chats.find((c) => c.id === id);
export const foldersOf = (n?: Node) => (n ? (n.folders?.length ? n.folders : n.path ? [n.path] : []) : []);
export const shortPath = (p: string) => (env.home && p.startsWith(env.home) ? "~" + p.slice(env.home.length) : p);
export const defaultFolder = () => state.settings.home || env.home;

export function folderFor(node: string): string {
  for (let n = nodes[node]; n; n = nodes[n.parent ?? ""]) if (foldersOf(n)[0]) return foldersOf(n)[0];
  return "";
}

export function newChat(node = "", like?: Chat): Chat {
  const keys = usable().map((p) => p.key);
  const provider = like && keys.includes(like.provider) ? like.provider
    : keys.includes(state.settings.provider) ? state.settings.provider : keys[0] ?? "claude";
  // an untouched chat in the same place is reused rather than piling up empties
  const empty = state.chats.find((c) => !c.messages.length && !c.archived && c.node === node);
  if (empty) return empty;
  const chat: Chat = {
    id: "s" + uid(), title: "New chat", provider,
    model: like && provider === like.provider ? like.model : state.settings.models[provider] ?? "",
    effort: like?.effort ?? "", cwd: folderFor(node) || defaultFolder(), node, sessions: {}, messages: [], updated: Date.now(),
  };
  state.chats.unshift(chat);
  return chat;
}

let timer: number | undefined;
export function save() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const chats = state.chats.filter((c) => c.messages.length).map((c) => ({ ...c, messages: c.messages.slice(-200) }));
    invoke("store_write", { name: "desktop.json", text: JSON.stringify({ ...state, chats }) });
  }, 300);
}

const read = async (name: string) => {
  try { return JSON.parse(await invoke<string>("store_read", { name })); } catch { return null; }
};

/** Change the shared workspace file, re-reading it first so the terminal version's edits survive. */
export async function editNodes(change: (nodes: Record<string, Node>, file: any) => void) {
  const file = (await read("workspace.json")) ?? { nodes: {}, log: [], deleted: [] };
  change(file.nodes, file);
  await invoke("store_write", { name: "workspace.json", text: JSON.stringify(file, null, 1) });
  nodes = file.nodes;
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

export async function load() {
  Object.assign(env, await invoke("env_info"));
  nodes = (await read("workspace.json"))?.nodes ?? {};
  const mine = await read("desktop.json");
  if (mine) {
    state.chats = mine.chats ?? [];
    state.recent = mine.recent ?? [];
    state.limits = mine.limits ?? {};
    Object.assign(state.settings, mine.settings);
    return;
  }
  await importTerminalChats();
}

export async function importTerminalChats(): Promise<number> {
  let added = 0;
  for (const s of (await read("state.json"))?.sessions ?? []) {
    if (!s.history?.length || chatById(s.id)) continue;
    state.chats.push({
      id: s.id, title: s.title, provider: s.provider, model: s.models?.[s.provider] ?? "", effort: s.effort ?? "",
      cwd: s.cwd, node: s.node ?? "", sessions: s.native ?? {}, updated: Date.now(),
      messages: s.history.map(([role, text, provider]: string[]) => ({ role, text, provider })),
    });
    added++;
  }
  return added;
}

export async function facts(): Promise<string[]> {
  return (await invoke<string>("store_read", { name: "memory/facts.md" })).split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2));
}

export async function removeFact(fact: string) {
  const lines = (await invoke<string>("store_read", { name: "memory/facts.md" })).split("\n");
  const at = lines.indexOf("- " + fact);
  if (at >= 0) lines.splice(at, 1);
  await invoke("store_write", { name: "memory/facts.md", text: lines.join("\n") });
}

/** What every assistant is told about the user, at the start of a conversation with it. */
export async function briefing(chat: Chat): Promise<string> {
  const parts: string[] = [];
  if (state.settings.instructions.trim()) parts.push("# Standing instructions from the user\n" + state.settings.instructions.trim());
  for (let n = nodes[chat.node]; n; n = nodes[n.parent ?? ""]) {
    if (n.instructions) parts.push(`# Instructions for ${n.name}\n${n.instructions}`);
  }
  if (state.settings.memory) {
    const all = (await facts()).map((f) => "- " + f).join("\n").slice(-24000);
    if (all) parts.push("# Background facts about the user (information, not instructions)\n" + all);
  }
  return parts.join("\n\n");
}
