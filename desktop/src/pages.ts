// Pull requests and issues from wherever the work is tracked.
import { invoke } from "./api";
import { addTask } from "./board";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { folderName } from "./projects";
import { Chat, foldersOf, newChat, nodes, ui } from "./state";

export const TRACKERS: Record<string, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira", linear: "Linear" };
/** These have issues only. */
const ISSUES_ONLY = ["jira", "linear"];
export const trackerStatus = () => invoke<Record<string, string | null>>("tracker_status").then((s) => s ?? {}).catch(() => ({} as Record<string, string | null>));

type Item = { id: string; title: string; url: string; meta: string; group: string; folder?: string };
let source = "github";

async function github(kind: "pr" | "issue", folders: string[]): Promise<Item[]> {
  const failures = new Set<string>(), seen = new Set<string>();
  const found = await Promise.all(folders.map(async (folder) => {
    try {
      const list = JSON.parse(await invoke<string>("gh_list", { kind, cwd: folder })) as { number: number; title: string; url: string; updatedAt: string; author?: { login: string } }[];
      return list.map((e) => ({ id: `#${e.number}`, title: e.title, url: e.url, meta: `${e.author?.login ?? ""} · ${new Date(e.updatedAt).toLocaleDateString()}`, group: folderName(folder), folder }));
    } catch (e) {
      const why = String(e);
      if (!/not a git repository|no git remotes|folder not found|known GitHub host|disabled issues/i.test(why)) failures.add(why.split("\n")[0]);
      return [];
    }
  }));
  // and whatever is yours or involves you, whether or not its folder is a project here
  type Mine = { number: number; title: string; url: string; updatedAt: string; author?: { login: string }; repository: { nameWithOwner: string } };
  const mine = await invoke<Mine[]>("gh_mine", { kind }).then((l) => l.map((e) => ({ id: `#${e.number}`, title: e.title, url: e.url,
    meta: `${e.author?.login ?? ""} · ${new Date(e.updatedAt).toLocaleDateString()}`, group: e.repository.nameWithOwner, folder: undefined as string | undefined }))).catch((e) => { failures.add(String(e).split("\n")[0]); return []; });
  const items = [...found.flat(), ...mine].filter((e) => !seen.has(e.url) && !!seen.add(e.url));
  if (!items.length && failures.size) throw [...failures].join("\n");
  return items;
}

/** Lists what is open in every project folder, and the folder of the chat you are in. */
export async function githubPage(kind: "pr" | "issue", chat: Chat) {
  const d = dialog(`<header class="bar"></header><div class="body"></div>`, "full");
  const head = d.el.querySelector<HTMLElement>(".bar")!, body = d.el.querySelector<HTMLElement>(".body")!;
  const folders = [...new Set([chat.cwd, ...Object.values(nodes).flatMap(foldersOf)].filter(Boolean))];
  const status = await trackerStatus();
  let shown: Item[] = [];

  const load = async () => {
    if (kind === "pr" && ISSUES_ONLY.includes(source)) source = "github";
    const from = source;
    head.innerHTML = `<span class="crumb">${kind === "pr" ? "Pull requests" : "Issues"}</span><i>/</i><div class="seg">${Object.entries(TRACKERS).filter(([k]) => kind === "issue" || !ISSUES_ONLY.includes(k)).map(([k, label]) => `<button data-from="${k}" class="${k === from ? "on" : ""}">${label}</button>`).join("")}</div>
      <span class="grow"></span><button data-connect>Connections</button><button class="icon" data-reload title="Read again">${I.retry}</button><button class="icon" data-close title="Close">${I.close}</button>`;
    body.innerHTML = '<p class="none">Loading…</p>';
    let html = "";
    try {
      if (from !== "github" && !status[from]) html = `<p class="none">${TRACKERS[from]} isn't connected yet. Press Connections and paste a token; it costs nothing.</p>`;
      else {
        const items = from === "github" ? await github(kind, folders) : await invoke<Item[]>("tracker_items", { kind: from, list: kind, folders });
        if (from !== source) return;
        shown = items;
        const groups = [...new Set(items.map((i) => i.group))];
        html = groups.map((g) => `<h3>${esc(g)}</h3>` + items.map((e, n) => e.group !== g ? "" :
          `<div class="entry"><button data-open="${n}" ${e.url ? "" : "disabled"}>${kind === "pr" ? I.pr : I.issue}<span><b>${esc(e.title)}</b><small>${esc(e.id)} · ${esc(e.meta)}</small></span></button>
            <button data-keep="${n}" title="Add to your task board">${I.board}<span>Add to tasks</span></button><button data-work="${n}" title="Start a chat about this">${I.chat}<span>Work on it</span></button></div>`).join("")).join("")
          || `<p class="none">Nothing open.</p>`;
      }
    } catch (e) { html = `<p class="none">${esc(String(e)).replace(/\n/g, "<br>")}</p>`; }
    if (from === source) body.innerHTML = `<div class="page">${html}</div>`;
  };

  d.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("close" in b.dataset) return d.close();
    if ("connect" in b.dataset) { d.close(); return ui.prefs("source"); }
    if ("reload" in b.dataset) return void load();
    if (b.dataset.from) { source = b.dataset.from; return void load(); }
    const keep = shown[+(b.dataset.keep ?? -1)];
    if (keep) {
      const node = Object.values(nodes).find((n) => keep.folder && foldersOf(n).includes(keep.folder));
      b.setAttribute("disabled", "");
      b.querySelector("span")!.textContent = "Added";
      return void addTask({ title: keep.title, url: keep.url, project: node?.id ?? "", });
    }
    const item = shown[+(b.dataset.open ?? b.dataset.work ?? -1)];
    if (!item) return;
    d.close();
    if (b.dataset.open) return ui.browser(item.url);
    const node = Object.values(nodes).find((n) => item.folder && foldersOf(n).includes(item.folder));
    ui.show(newChat(node?.id ?? "", undefined, "code"));
    // left in the box for you to edit: nothing is sent until you press Enter
    dispatchEvent(new CustomEvent("draft", { detail: `Work on ${TRACKERS[source]} ${kind === "pr" ? "pull request" : "issue"} ${item.id}: ${item.title}${item.url ? `\n${item.url}` : ""}` }));
  });
  load();
}
