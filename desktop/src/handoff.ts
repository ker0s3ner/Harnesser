// When one plan runs out, the work moves to another assistant, and to a local model if you allow it.
import { Candidate, pickNext } from "./limits";
import { PROVIDERS } from "./providers";
import { Chat, state, usable } from "./state";
import { exhausted, windows } from "./usage";

const ORDER = ["claude", "codex", "antigravity", "gemini", "opencode", "ollama", "lmstudio"];
/** Refusals seen this session, for tools that don't report what is left. */
const refused = new Map<string, number>();
export const markSpent = (key: string) => refused.set(key, Date.now() + 30 * 60_000);
export const isSpent = (key: string) => !!exhausted(key) || (refused.get(key) ?? 0) > Date.now();

const candidates = (): Candidate[] => {
  const have = new Set(usable().map((p) => p.key));
  // other agents are only handed work once you have used them yourself
  const others = [...new Set(state.recent.map(([p]) => p))].filter((k) => !ORDER.includes(k));
  const order = [...ORDER.slice(0, -2), ...others, ...ORDER.slice(-2)];
  return order.filter((k) => have.has(k)).map((key) => ({ key, local: !!PROVIDERS[key].local, spent: isSpent(key),
    left: windows(key).length ? 1 - Math.max(...windows(key).map((w) => w.used)) : 0.5 }));
};

async function modelFor(key: string): Promise<string> {
  const p = PROVIDERS[key];
  if (!p.local) return state.settings.models[key] ?? "";
  const names = (await p.models(state.settings)).map(([id]) => id);
  return [state.settings.localModel, state.settings.models[key]].find((m) => m && names.includes(m)) ?? names[0] ?? "";
}

/** The next assistant and model to try, or null. Local ones whose server has no model are passed over. */
export async function successor(tried: Set<string>, localFallback = state.settings.localFallback): Promise<{ key: string; model: string } | null> {
  const skip = new Set(tried);
  for (;;) {
    const key = pickNext(candidates(), skip, localFallback);
    if (!key) return null;
    const model = await modelFor(key);
    if (model || !PROVIDERS[key].local) return { key, model };
    skip.add(key);
  }
}

export function moveTo(chat: Chat, key: string, model: string) {
  delete chat.sessions[key]; // its old session has missed everything since
  chat.provider = key;
  chat.model = model;
  chat.effort = "";
}
