// Where a chat's repository stands, and the branch menu: switch, branch off, work in a separate
// worktree, commit, push, open a pull request.
import { invoke } from "./api";
import { git, running } from "./chat";
import { ask, confirmBox, Item } from "./menu";
import { Chat, newChat, save, shortPath, ui } from "./state";

export type Repo = { top: string; branch: string; ahead: number; behind: number; upstream: boolean; files: number; add: number; del: number; worktree: boolean };

export async function readRepo(cwd: string): Promise<Repo | null> {
  const status = await git(cwd, "status", "--porcelain=v2", "--branch").catch(() => null);
  if (status === null) return null;
  const lines = status.split("\n");
  const head = (name: string) => lines.find((l) => l.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length).trim() ?? "";
  const ab = head("ab").match(/\+(\d+) -(\d+)/);
  const [top = cwd, dir = "", common = ""] = (await git(cwd, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir").catch(() => "")).trim().split("\n");
  const stat = await git(cwd, "diff", "--no-ext-diff", "--no-textconv", "--numstat", "HEAD").catch(() => "");
  let add = 0, del = 0;
  for (const l of stat.split("\n")) {
    const [a, d] = l.split("\t");
    add += +a || 0;
    del += +d || 0;
  }
  const branch = head("head");
  return {
    top, branch: branch === "(detached)" ? head("oid").slice(0, 7) : branch,
    ahead: +(ab?.[1] ?? 0), behind: +(ab?.[2] ?? 0), upstream: !!head("upstream"),
    files: lines.filter((l) => /^[12u?] /.test(l)).length, add, del,
    worktree: !!dir && !!common && dir.includes("/worktrees/"),
  };
}

type Doing = {
  changed(): void; // the branch or folder moved: read it again
  say(prompt: string): void; // ask the assistant
  run(command: string): void; // run it in the chat's shell, where it can be seen
  review(): void;
};

const failed = (e: unknown) => confirmBox("Git couldn't do that", String(e).trim().slice(0, 600), "OK");

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9._/-]+/g, "-").replace(/^[-./]+|[-./]+$/g, "");

/** A chat of its own on a new branch in its own folder, so two agents never edit the same files. */
async function worktree(chat: Chat, repo: Repo, doing: Doing) {
  const name = slug((await ask("New worktree on branch", "", false, "fix-login")) ?? "");
  if (!name) return;
  const path = `${repo.top.replace(/[/\\]+$/, "")}-${name.replace(/\//g, "-")}`;
  try { await git(repo.top, "worktree", "add", path, "-b", name); } catch (e) { return void failed(e); }
  go(chat, path);
  doing.changed();
}

/** Opens a chat in that folder, taking the assistant along. */
function go(from: Chat, cwd: string) {
  const next = newChat(from.node, from);
  next.cwd = cwd;
  next.sessions = {};
  save();
  ui.show(next);
  ui.refresh();
}

export async function branchMenu(chat: Chat, repo: Repo, doing: Doing): Promise<Item[]> {
  const busy = running.has(chat.id);
  const names = (await git(repo.top, "for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "--count=25", "refs/heads").catch(() => "")).split("\n").filter(Boolean);
  const trees = (await git(repo.top, "worktree", "list", "--porcelain").catch(() => "")).split("\n\n").flatMap((block) => {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    return path ? [{ path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? "detached" }] : [];
  });
  const to = async (...args: string[]) => {
    try { await git(repo.top, "switch", ...args); } catch (e) { return void failed(e); }
    doing.changed();
  };
  return [
    { label: "Switch branch", disabled: busy || names.length < 2, sub: names.map((n) => ({ label: n, checked: n === repo.branch, run: () => { if (n !== repo.branch) void to(n); } })) },
    { label: "New branch…", disabled: busy, run: async () => { const n = slug((await ask("New branch", "", false, "my-change")) ?? ""); if (n) void to("-c", n); } },
    { label: "New worktree chat…", run: () => void worktree(chat, repo, doing) },
    ...(trees.length > 1 ? [{ label: "Worktrees", sub: trees.map((t) => ({ label: t.branch, hint: shortPath(t.path), checked: t.path === repo.top, run: () => { if (t.path !== repo.top) go(chat, t.path); } })) }] : []),
    "-",
    { label: "Review changes", disabled: !repo.files, run: doing.review },
    { label: "Commit changes", disabled: busy || !repo.files, run: () => doing.say("Commit the current changes with a clear, accurate commit message. Do not push.") },
    { label: repo.upstream ? "Push" : "Publish branch", disabled: busy || (repo.upstream && !repo.ahead), run: () => doing.run(repo.upstream ? "git push" : "git push -u origin HEAD") },
    { label: "Pull", disabled: busy || !repo.upstream, run: () => doing.run("git pull --ff-only") },
    { label: "Create pull request", disabled: busy, run: () => doing.say("Open a pull request for this branch with gh. Commit and push first if needed, and write a short accurate title and description.") },
    "-",
    { label: "Copy branch name", run: () => { void navigator.clipboard.writeText(repo.branch); } },
    { label: "Refresh", run: () => { void invoke("proc_capture", { bin: "git", args: ["-C", repo.top, "fetch", "--quiet"] }).catch(() => {}).then(doing.changed); } },
  ];
}
