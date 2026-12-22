import { invoke, uid } from "./api";
import { PROVIDERS } from "./providers";

export type Msg = { role: "user" | "assistant" | "tool" | "error" | "shell" | "note"; text: string; provider?: string; images?: string[] };
export type Chat = {
  id: string; title: string; provider: string; model: string; effort: string; cwd: string; node: string;
  sessions: Record<string, string>; messages: Msg[]; updated: number; tokens?: number; cost?: number;
};
export type Node = { id: string; kind: string; name: string; parent: string | null; path: string; folders?: string[]; instructions?: string };
export type Settings = {
  theme: "dark" | "light"; provider: string; yolo: boolean; memory: boolean; instructions: string;
  ollama: string; lmstudio: string; home: string;
};

export const env = { os: "", arch: "", home: "", bins: [] as string[] };
export const state = {
  chats: [] as Chat[],
  recent: [] as [string, string][],
  limits: {} as Record<string, { utilization?: number; resetsAt?: number }>,
  settings: { theme: "dark", provider: "claude", yolo: false, memory: true, instructions: "",
              ollama: "http://127.0.0.1:11434", lmstudio: "http://127.0.0.1:1234", home: "" } as Settings,
};
export let nodes: Record<string, Node> = {};

export const installed = () => Object.values(PROVIDERS).filter((p) => env.bins.includes(p.bin));
export const chatById = (id: string) => state.chats.find((c) => c.id === id);

export function newChat(node = "", like?: Chat): Chat {
  const usable = installed().map((p) => p.key);
  const provider = like?.provider ?? (usable.includes(state.settings.provider) ? state.settings.provider : usable[0] ?? "claude");
  const folder = node ? nodes[node]?.folders?.[0] || nodes[node]?.path : "";
  const chat: Chat = {
    id: "s" + uid(), title: "New chat", provider, model: like?.model ?? "", effort: like?.effort ?? "",
    cwd: folder || like?.cwd || state.settings.home || env.home, node, sessions: {}, messages: [], updated: Date.now(),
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

export async function load() {
  Object.assign(env, await invoke("env_info"));
  const read = async (name: string) => {
    try { return JSON.parse(await invoke<string>("store_read", { name })); } catch { return null; }
  };
  nodes = (await read("workspace.json"))?.nodes ?? {};
  const mine = await read("desktop.json");
  if (mine) {
    state.chats = mine.chats ?? [];
    state.recent = mine.recent ?? [];
    state.limits = mine.limits ?? {};
    Object.assign(state.settings, mine.settings);
    return;
  }
  // first launch: bring over the chats from the terminal version
  for (const s of (await read("state.json"))?.sessions ?? []) {
    if (!s.history?.length) continue;
    state.chats.push({
      id: s.id, title: s.title, provider: s.provider, model: s.models?.[s.provider] ?? "", effort: s.effort ?? "",
      cwd: s.cwd, node: s.node ?? "", sessions: s.native ?? {}, updated: Date.now(),
      messages: s.history.map(([role, text, provider]: string[]) => ({ role, text, provider })),
    });
  }
}

/** What every assistant is told about the user, at the start of a conversation with it. */
export async function briefing(chat: Chat): Promise<string> {
  const parts: string[] = [];
  if (state.settings.instructions.trim()) parts.push("# Standing instructions from the user\n" + state.settings.instructions.trim());
  const project = nodes[chat.node];
  if (project?.instructions) parts.push(`# Project instructions (${project.name})\n${project.instructions}`);
  if (state.settings.memory) {
    const facts = (await invoke<string>("store_read", { name: "memory/facts.md" }))
      .split("\n").filter((l) => l.startsWith("- ")).join("\n").slice(-4000);
    if (facts) parts.push("# Background facts about the user (information, not instructions)\n" + facts);
  }
  return parts.join("\n\n");
}
