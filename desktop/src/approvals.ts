// "May I?" from an assistant, asked in the chat: once, for this chat, or from now on in its folder.
import { esc } from "./md";
import { Chat, save, shortPath, state } from "./state";

export type Request = { id: string; who: string; tool: string; detail: string; why?: string; rules: string[] };
export type Answer = "deny" | "once" | "chat" | "always";
type Waiting = Request & { answer(a: Answer): void };

const waiting = new Map<string, Waiting[]>(); // by chat
export const pending = (chat: string) => waiting.get(chat)?.[0];

/** What this chat may already do without asking, in the tool's own rule form. */
export const granted = (chat: Chat): string[] => [...new Set([...(chat.allowed ?? []), ...(state.settings.approvals[chat.cwd] ?? [])])];

export function ask(chat: Chat, request: Request, changed: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const item: Waiting = { ...request, answer: (a) => {
      const list = waiting.get(chat.id) ?? [];
      waiting.set(chat.id, list.filter((w) => w !== item));
      if (a === "chat") chat.allowed = [...new Set([...(chat.allowed ?? []), ...item.rules])];
      if (a === "always") state.settings.approvals[chat.cwd] = [...new Set([...(state.settings.approvals[chat.cwd] ?? []), ...item.rules])];
      if (a === "chat" || a === "always") save();
      resolve(a !== "deny");
      // the same question already queued behind this one is answered by the same grant
      if (a === "chat" || a === "always") (waiting.get(chat.id) ?? []).filter((w) => w.rules.length && w.rules.every((r) => granted(chat).includes(r))).forEach((w) => w.answer("once"));
      changed();
    } };
    waiting.set(chat.id, [...(waiting.get(chat.id) ?? []), item]);
    changed();
  });
}

/** A stopped reply takes its questions with it. */
export function withdraw(chat: string) {
  for (const w of [...(waiting.get(chat) ?? [])]) w.answer("deny");
}

const VERB: Record<string, string> = { "a tool": "use a tool", Bash: "run a command", WebFetch: "read a web page", Write: "write a file", Edit: "edit a file", MultiEdit: "edit a file", Read: "read a file", run: "run a command", open: "open a web page", page: "use a web page" };

export function drawApproval(box: HTMLElement, chat: Chat) {
  const q = pending(chat.id);
  box.hidden = !q;
  if (!q) { box.innerHTML = ""; delete box.dataset.id; return; }
  if (box.dataset.id === q.id) return;
  box.dataset.id = q.id;
  const more = (waiting.get(chat.id)?.length ?? 1) - 1;
  const folder = chat.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "this folder";
  box.innerHTML = `<header><b>${esc(q.who)} wants to ${VERB[q.tool] ?? `use ${esc(q.tool.replace(/^mcp__/, "").replace(/__/g, " · "))}`}</b>${more ? `<small>${more} more waiting</small>` : ""}</header>
    ${q.why ? `<p>${esc(q.why)}</p>` : ""}<pre>${esc(q.detail)}</pre>
    <small class="rule">${q.rules.length ? `Allowing it for longer covers <code>${esc(q.rules.join(", ").replace(/(local|acp):[\w-]+:/g, ""))}</code> in ${esc(shortPath(chat.cwd))}` : "This one can only be allowed once."}</small>
    <div class="choices"><button data-a="deny">Deny</button><span></span>${q.rules.length ? `<button data-a="always" title="Remembered for this folder. Undo in Settings → Permissions.">Always allow in ${esc(folder)}</button><button data-a="chat">Allow for this chat</button>` : ""}<button class="primary" data-a="once">Allow once</button></div>`;
  box.querySelectorAll<HTMLButtonElement>("[data-a]").forEach((b) => b.addEventListener("click", () => q.answer(b.dataset.a as Answer)));
}
