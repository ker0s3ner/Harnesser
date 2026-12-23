// Reading and updating memory. A model keeps the topics tidy when asked to, or after replies if that is switched on.
import { invoke } from "./api";
import { PROVIDERS } from "./providers";
import { Chat, env, nodes, state, usable } from "./state";
import { apply, parse, Topic, write } from "./topics";

export const loadTopics = async (): Promise<Topic[]> => parse(await invoke<string>("store_read", { name: "memory/facts.md" }));
export const saveTopics = (topics: Topic[]) => invoke("store_write", { name: "memory/facts.md", text: write(topics) });

export const facts = async () => (await loadTopics()).flatMap((t) => t.facts);

/** The project a chat is filed under, if any: what it learns is kept there. */
export function projectOf(node: string): string {
  for (let n = nodes[node]; n; n = nodes[n.parent ?? ""]) if (n.kind === "project") return n.id;
  return "";
}

/** What a chat is told: shared topics and its own project's. A project can opt out of the shared ones. */
export async function recall(chat: Chat): Promise<string> {
  const project = projectOf(chat.node);
  const topics = (await loadTopics()).filter((t) => (t.project ? t.project === project : !nodes[project]?.isolated));
  return topics.map((t) => `## ${t.title}\n${t.facts.map((f) => `- ${f}`).join("\n")}`).join("\n").slice(-24000);
}

/** Models that can be run with no way to change anything. */
const SAFE = ["claude", "codex", "ollama", "lmstudio"];

/**
 * Asks a model what to add to or drop from memory. `said` is either an instruction from the user
 * ("forget that I use Emacs") or an exchange to learn from. Returns the number of lines changed.
 */
export async function updateMemory(said: string, chat?: Chat): Promise<number> {
  const keys = usable().map((p) => p.key).filter((k) => SAFE.includes(k));
  const key = chat && keys.includes(chat.provider) ? chat.provider : keys[0];
  if (!key) throw new Error("Updating memory needs Claude, Codex, Ollama or LM Studio.");
  const provider = PROVIDERS[key];
  let model = key === "claude" ? "claude-haiku-5-5" : chat?.provider === key ? chat.model : state.settings.models[key] ?? "";
  if (!model && provider.local) model = (await provider.models(state.settings))[0]?.[0] ?? "";
  const project = chat ? projectOf(chat.node) : "";
  const current = (await loadTopics()).filter((t) => !t.project || t.project === project);
  const prompt = `You maintain a short memory about a user, grouped into topics, that later conversations are given.
Save only durable things: who they are, preferences, projects, decisions, corrections they made. Never save secrets, passwords, sensitive personal matters, one-off requests, or anything only the assistant or a web page claimed.
To correct a line, remove it (quoting it exactly) and add the new one. Reuse an existing topic where one fits.
Reply with JSON only: {"changes":[{"topic":"Short title","add":["fact"],"remove":["exact existing line"]}]}. Nothing to change: {"changes":[]}.

<memory>
${write(current) || "(empty)"}
</memory>

<new>
${said.slice(0, 6000)}
</new>`;
  let text = "", failed = "";
  const run = provider.run({ prompt, model, effort: "", session: "", cwd: env.scratch, yolo: false, memory: "", images: [], urls: state.settings, oneShot: true },
    (e) => { if (e.kind === "text") text += e.text; if (e.kind === "error") failed = e.text; });
  const limit = setTimeout(() => run.stop(), 120_000);
  await run.done;
  clearTimeout(limit);
  if (failed) throw new Error(failed);
  const found = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!found) throw new Error("The model's answer could not be read.");
  // read again: something else may have written while the model was thinking
  const topics = await loadTopics();
  const changed = apply(topics, JSON.parse(found).changes, project);
  if (changed) await saveTopics(topics);
  return changed;
}
