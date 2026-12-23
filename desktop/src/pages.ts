// The pages behind the bottom bar: pull requests, issues and usage.
import { invoke } from "./api";
import { buddy } from "./buddies";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { folderName } from "./projects";
import { Chat, foldersOf, installed, nodes, state, ui } from "./state";
import { refreshUsage, windows } from "./usage";

function page(title: string) {
  const d = dialog(`<header><h2>${title}</h2><button class="icon" data-close title="Close">${I.close}</button></header><div class="body"><p class="none">Loading…</p></div>`, "sheet-dialog page-dialog");
  d.el.querySelector("[data-close]")!.addEventListener("click", d.close);
  return { ...d, body: d.el.querySelector<HTMLElement>(".body")! };
}

type Entry = { number: number; title: string; url: string; updatedAt: string; author?: { login: string } };

/** Lists what is open in every project folder, and the folder of the chat you are in. */
export async function githubPage(kind: "pr" | "issue", chat: Chat) {
  const d = page(kind === "pr" ? "Pull requests" : "Issues");
  const folders = [...new Set([chat.cwd, ...Object.values(nodes).flatMap(foldersOf)].filter(Boolean))];
  const failures = new Set<string>(), seen = new Set<string>();
  const groups = await Promise.all(folders.map(async (folder) => {
    try { return { folder, list: JSON.parse(await invoke<string>("gh_list", { kind, cwd: folder })) as Entry[] }; }
    catch (e) {
      const why = String(e);
      if (!/not a git repository|no git remotes|folder not found|known GitHub host|disabled issues/i.test(why)) failures.add(why.split("\n")[0]);
      return { folder, list: [] as Entry[] };
    }
  }));
  d.body.innerHTML = groups.map(({ folder, list }) => {
    const fresh = list.filter((e) => !seen.has(e.url) && seen.add(e.url));
    return fresh.length ? `<h3>${esc(folderName(folder))}</h3>` + fresh.map((e) =>
      `<button class="entry" data-url="${esc(e.url)}">${kind === "pr" ? I.pr : I.issue}<span><b>${esc(e.title)}</b><small>#${e.number} · ${esc(e.author?.login ?? "")} · ${new Date(e.updatedAt).toLocaleDateString()}</small></span></button>`).join("") : "";
  }).join("") || `<p class="none">${failures.size ? [...failures].map(esc).join("<br>") : `No open ${kind === "pr" ? "pull requests" : "issues"} in your project folders.`}</p>`;
  d.body.addEventListener("click", (e) => {
    const url = (e.target as HTMLElement).closest<HTMLElement>("[data-url]")?.dataset.url;
    if (url) { d.close(); ui.browser(url); }
  });
}

const when = (seconds: number) => (seconds ? `resets ${new Date(seconds * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "");

export async function usagePage() {
  const d = page("Usage");
  await refreshUsage();
  d.body.innerHTML = installed().map((p) => {
    const mine = state.chats.filter((c) => c.provider === p.key && c.messages.length);
    const tokens = mine.reduce((n, c) => n + (c.tokens ?? 0), 0), cost = mine.reduce((n, c) => n + (c.cost ?? 0), 0);
    const bars = windows(p.key).map((w) => `<div class="meter-row"><small>This ${w.label}</small><i><u style="width:${Math.round(w.used * 100)}%"></u></i><small>${Math.round(w.used * 100)}% used ${when(w.resets)}</small></div>`).join("");
    const none = p.local ? "Runs on this computer: no limits." : p.key === "claude" ? "Limits appear after Claude's next reply." : "This tool doesn't report its limits.";
    return `<div class="use"><div>${buddy(p.key)}<b>${p.label}</b><small>${mine.length} chat${mine.length === 1 ? "" : "s"}${tokens ? ` · ${tokens.toLocaleString()} tokens` : ""}${cost ? ` · $${cost.toFixed(2)}` : ""}</small></div>${bars || `<p class="none">${none}</p>`}</div>`;
  }).join("") || '<p class="none">No assistants found.</p>';
}
