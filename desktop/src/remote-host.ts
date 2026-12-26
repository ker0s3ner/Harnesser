// The window's side of Harnesser Web: answers what the phone or browser page asks (remote.rs carries it).
// Everything it can do is listed here. It cannot run shell commands, change permissions or allow anything for
// longer than the one request.
import { listen } from "@tauri-apps/api/event";
import { invoke } from "./api";
import { pending } from "./approvals";
import { post, running } from "./chat";
import { catalogNow, modelName } from "./picker";
import { PROVIDERS } from "./providers";
import { queueOf } from "./queue";
import { Chat, chatById, Kind, newChat, nodes, save, state, ui, usable } from "./state";

const label = (key: string) => PROVIDERS[key]?.label ?? key;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const summary = (c: Chat) => ({ id: c.id, title: c.title, kind: c.kind, agent: label(c.provider), updated: c.updated,
  running: running.has(c.id), waiting: !!pending(c.id) });

function full(c: Chat) {
  const q = pending(c.id);
  return {
    ...summary(c), provider: c.provider, model: c.model, modelName: modelName(c.provider, c.model),
    phase: running.get(c.id)?.phase ?? "",
    messages: c.messages.slice(-60).map((m) => ({ role: m.role, text: clip(m.text, m.role === "tool" ? 300 : 20_000), failed: m.failed, done: m.done })),
    todos: c.todos ?? [],
    queued: queueOf(c.id).map((i) => clip(i.text, 300)),
    ask: q ? { id: q.id, who: q.who, tool: q.tool, detail: q.detail, why: q.why ?? "" } : null,
  };
}

function handle({ method, params = {} }: { method: string; params?: any }): unknown {
  const chat = () => {
    const c = chatById(String(params.id));
    if (!c) throw new Error("That chat is gone");
    return c;
  };
  switch (method) {
    case "list": return {
      chats: state.chats.filter((c) => c.messages.length && !c.archived).sort((a, b) => b.updated - a.updated).slice(0, 80).map(summary),
      projects: Object.values(nodes).filter((n) => n.kind === "project").map((n) => ({ id: n.id, name: n.name })),
    };
    case "chat": return full(chat());
    case "agents": {
      const models = new Map(catalogNow());
      return usable().map((p) => ({ key: p.key, label: p.label, models: (models.get(p.key) ?? []).map(([id, name]) => [id, name]) }));
    }
    case "new": {
      const kind: Kind = params.kind === "code" ? "code" : "chat";
      const c = newChat(kind === "code" && nodes[params.project] ? String(params.project) : "", undefined, kind);
      ui.refresh();
      return { id: c.id };
    }
    case "model": {
      const c = chat(), provider = String(params.provider), model = String(params.model ?? "");
      if (running.has(c.id)) throw new Error("Wait for the reply to end");
      if (!usable().some((p) => p.key === provider)) throw new Error("That assistant isn't available");
      if (provider !== c.provider || model !== c.model) delete c.sessions[provider];
      Object.assign(c, { provider, model, effort: "" });
      save(); ui.refresh();
      return full(c);
    }
    case "send": {
      const text = String(params.text ?? "").trim();
      if (!text) throw new Error("Nothing to send");
      post(chat(), text);
      return {};
    }
    case "stop": running.get(chat().id)?.stop(); return {};
    case "answer": {
      const q = pending(chat().id);
      if (!q || q.id !== params.ask) throw new Error("That question has already been answered");
      q.answer(params.allow === true ? "once" : "deny");
      return {};
    }
    default: throw new Error("Unknown request");
  }
}

/** Starts answering, and switches the server on if it was on last time. */
export async function hostRemote() {
  await listen<{ rid: number; body: any }>("remote-call", ({ payload }) => {
    let answer: unknown;
    try { answer = { ok: handle(payload.body ?? {}) }; } catch (e: any) { answer = { error: String(e?.message ?? e) }; }
    void invoke("remote_reply", { rid: payload.rid, json: JSON.stringify(answer) });
  });
  if (state.settings.remote !== "off") await invoke("remote_set", { reach: state.settings.remote }).catch((e) => console.warn("Harnesser Web:", e));
}
