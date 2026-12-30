// Chat names: a quick one from the first message, then a better one from a model.
import { PROVIDERS } from "./providers";
import { Chat, env, save, state, ui } from "./state";

/** Only backends that can be run with no way to change anything. */
const SAFE = ["claude", "codex", "ollama", "lmstudio"];

export function quickTitle(prompt: string): string {
  const line = prompt.replace(/https?:\/\/\S+/g, "").split(/[\n.?!]/).find((l) => l.trim().length > 2) ?? prompt;
  const words = line.replace(/^\s*(so|hey|hi|ok|okay|please|can you|could you|i want to|i need to|how do i|how can we)[,\s]+/i, "").trim().split(/\s+/).slice(0, 6).join(" ");
  const title = words.slice(0, 48).replace(/[,;:\-]+$/, "");
  return title ? title[0].toUpperCase() + title.slice(1) : "New chat";
}

/** One short question to the chat's own model, with no way for it to change anything. "" if it can't. */
export async function oneShot(chat: Chat, prompt: string): Promise<string> {
  const provider = PROVIDERS[chat.provider];
  if (!provider || !SAFE.includes(provider.key)) return "";
  let text = "", failed = false;
  let model = provider.key === "claude" ? "claude-haiku-5-5" : chat.model;
  if (!model && provider.local) model = (await provider.models(state.settings))[0]?.[0] ?? "";
  const run = provider.run({ prompt, model, effort: "", session: "", cwd: env.home, yolo: false, memory: "", images: [], urls: state.settings, oneShot: true },
    (e) => { if (e.kind === "text") text += e.text; if (e.kind === "error") failed = true; });
  const limit = setTimeout(() => run.stop(), 60_000);
  await run.done;
  clearTimeout(limit);
  return failed ? "" : text.trim();
}

export async function modelTitle(chat: Chat) {
  const talk = chat.messages.filter((m) => m.role === "user" || m.role === "assistant").slice(0, 2)
    .map((m) => `${m.role}: ${m.text.slice(0, 700)}`).join("\n");
  if (!talk) return;
  const text = await oneShot(chat, `Write a title of 3 to 6 words for the conversation below. Reply with the title only, no quotes.\n\n<conversation>\n${talk}\n</conversation>`);
  const title = text.split("\n")[0].replace(/^["'#*\s]+|["'*\s.]+$/g, "").slice(0, 60);
  if (!title || chat.named === "user") return;
  chat.title = title;
  chat.named = "auto";
  save();
  ui.refresh();
}
