// Stands in for the native side in the web demo: everything is made up and stays in the page.
import { desktop, files, HOME, memory, tasks, workspace } from "./data";
import { emit } from "./event";

const store: Record<string, string> = {
  "desktop.json": JSON.stringify(desktop), "workspace.json": JSON.stringify(workspace), "tasks.json": JSON.stringify(tasks), "memory/facts.md": memory,
};
const NOTE = "This is the web demo, so nothing really runs. Download Harnesser to use it on your own computer.";
const PATCH = `diff --git a/src/orders.ts b/src/orders.ts
--- a/src/orders.ts
+++ b/src/orders.ts
@@ -8,4 +8,4 @@ export function upcoming(orders: Order[]) {
   const open = orders.filter((o) => !o.collected);
-  return open.sort((a, b) => a.pickup.toString().localeCompare(b.pickup.toString()));
+  return open.sort((a, b) => a.pickup.getTime() - b.pickup.getTime());
 }
 
diff --git a/src/orders.test.ts b/src/orders.test.ts
new file mode 100644
--- /dev/null
+++ b/src/orders.test.ts
@@ -0,0 +1,3 @@
+test("sorts by date, not by text", () => {
+  expect(upcoming([tenth, second])).toEqual([second, tenth]);
+});
`;
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

function list(path: string) {
  const base = path.replace(/\/$/, "") + "/", seen = new Map<string, boolean>();
  for (const f of Object.keys(files)) {
    if (!f.startsWith(base)) continue;
    const [name, ...rest] = f.slice(base.length).split("/");
    seen.set(name, rest.length > 0);
  }
  return [...seen].map(([name, dir]) => ({ name, dir })).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

const relative = (root: string) => Object.keys(files).filter((f) => f.startsWith(root + "/")).map((f) => f.slice(root.length + 1));

function git(args: string[]) {
  const cwd = args[1], what = args.slice(4);
  if (what.includes("--show-current")) return "main\n";
  if (what.includes("rev-parse")) return what.includes("--show-toplevel") ? cwd : "main\n";
  if (what.includes("ls-files")) return what.includes("--others") && !what.includes("--cached") ? "" : relative(cwd).join("\n");
  if (what.includes("--numstat")) return "1\t1\tsrc/order/form.ts\n";
  if (what.includes("status")) return "# branch.oid 1a2b3c4d5e\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +1 -0\n1 .M N... 100644 100644 100644 a b src/order/form.ts\n";
  if (what.includes("for-each-ref")) return "main\npickup-time\nopening-hours\n";
  if (what.includes("worktree")) return `worktree ${cwd}\nbranch refs/heads/main\n\nworktree ${cwd}-pickup-time\nbranch refs/heads/pickup-time\n`;
  if (what.includes("diff")) return PATCH;
  return "";
}

/** A command typed with ! or into the terminal. */
function reply(command: string): string {
  const c = command.trim();
  if (c === "ls") return "README.md  package.json  src\n";
  if (/^git status/.test(c)) return "On branch main\n  modified:   src/order/form.ts\n";
  if (/test/.test(c)) return " ✓ order/form.test.ts (14)\n\n Tests  14 passed (14)\n";
  return c ? NOTE + "\n" : "";
}

const usage = () => {
  const hour = Math.floor(Date.now() / 3_600_000), rows = [];
  for (let d = 29; d >= 0; d--) {
    for (const [provider, model, scale] of [["claude", "claude-sonnet-5-6", 1], ["codex", "gpt-5.2-codex", 0.45], ["opencode", "qwen3-coder", 0.15]] as const) {
      const k = scale * (0.4 + Math.abs(Math.sin(d * 1.7 + scale * 9)));
      rows.push({ hour: hour - d * 24, provider, model, session: d * 3 + rows.length % 3, input: 40_000 * k, read: 900_000 * k, write: 60_000 * k, write_long: 0, output: 22_000 * k, thinking: 4_000 * k });
    }
  }
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([key, v]) => [key, typeof v === "number" ? Math.round(v) : v])));
};
const price = (input: number, output: number) => ({ input_cost_per_token: input / 1e6, output_cost_per_token: output / 1e6, cache_read_input_token_cost: input / 1e7 });

let saved = 1, weekly = 74;
const ptys = new Map<string, string>();

export async function invoke<T = any>(command: string, args: any = {}): Promise<T> {
  const answer = (): any => {
    switch (command) {
      case "env_info": return { os: "macos", arch: "aarch64", home: HOME, scratch: `${HOME}/chat`, bins: ["claude", "codex", "gemini", "agy", "opencode", "ollama", "qwen", "git"] };
      case "store_read": if (args.name in store) return store[args.name]; throw "not there";
      case "store_write": store[args.name] = args.text; return;
      case "store_backup": return;
      case "blob_put": { const name = String(Object.keys(store).length).padStart(32, "0"); store[name] = args.text; return name; }
      case "blob_get": return store[args.name];
      case "app_version": return "1.1.0";
      case "acp_allow": return [];
      case "remote_info": case "remote_set": case "remote_forget": return { on: false, url: "", link: "" };
      case "proc_capture":
        if (args.bin === "lsof") return "p1\ncnode\nn*:5173\np2\ncPython\nn127.0.0.1:8000\n";
        if (args.bin === "git") return git(args.args);
        if (args.bin === "codex") return args.args[0] === "debug" ? JSON.stringify({ models: [{ slug: "gpt-5.2-codex", display_name: "GPT-5.2 Codex" }, { slug: "gpt-5.2", display_name: "GPT-5.2" }] }) : "Logged in";
        if (args.bin === "opencode") return "opencode/qwen3-coder\n";
        if (args.bin === "agy") return "";
        return '{"loggedIn":true}';
      case "http_get": return args.url.includes("11434") ? JSON.stringify({ models: [{ name: "gemma4:e4b", size: 9600000000 }, { name: "qwen3-coder:30b", size: 18600000000 }] }) : "{}";
      case "shell_start":
        setTimeout(() => { emit("proc", { id: args.id, kind: "out", data: reply(args.command) }); emit("proc", { id: args.id, kind: "exit", data: "0" }); }, 500);
        return;
      case "proc_kill": emit("proc", { id: args.id, kind: "exit", data: "-1" }); return;
      case "pty_open": ptys.set(args.id, ""); setTimeout(() => emit("pty", { id: args.id, data: b64(`${NOTE}\r\nTry ls, git status or npm test.\r\n$ `) }), 100); return;
      case "pty_write": {
        let line = ptys.get(args.id) ?? "", out = "";
        for (const ch of args.data as string) {
          if (ch === "\r") { out += "\r\n" + reply(line).replace(/\n/g, "\r\n") + "$ "; line = ""; }
          else if (ch === "\x7f") { if (line) { line = line.slice(0, -1); out += "\b \b"; } }
          else if (ch >= " ") { line += ch; out += ch; }
        }
        ptys.set(args.id, line);
        emit("pty", { id: args.id, data: b64(out) });
        return;
      }
      case "codex_account": return { rateLimits: { primary: { usedPercent: 22, resetsAt: Math.round(Date.now() / 1000) + 7_000 }, secondary: { usedPercent: weekly, resetsAt: Math.round(Date.now() / 1000) + 300_000 } },
        rateLimitResetCredits: { availableCount: saved, credits: saved ? [{ id: "demo", title: "Holiday reset", status: "available", expiresAt: Math.round(Date.now() / 1000) + 900_000 }] : [] } };
      case "codex_reset": saved = 0; weekly = 0; return "reset";
      case "usage_scan": return usage();
      case "usage_prices": return JSON.stringify({ "claude-sonnet-5-6": price(3, 15), "gpt-5.2-codex": price(1.75, 14), "qwen3-coder": price(0.3, 1.2) });
      case "fs_list": return list(args.path);
      case "fs_read": if (args.path in files) return files[args.path]; throw "not there";
      case "agent_list": return relative(args.root);
      case "agent_read": if (`${args.root}/${args.path}` in files) return files[`${args.root}/${args.path}`]; throw "not there";
      case "agent_bytes": return "";
      case "agent_export": return `${HOME}/Downloads/${args.path.split("/").pop()}`;
      case "agent_write": files[`${args.root}/${args.path}`] = args.content; return "written";
      case "gh_list": return "[]";
      case "gh_mine": return args.kind === "pr"
        ? [{ number: 42, title: "Show opening hours on the order page", url: "https://example.com/pr/42", updatedAt: new Date().toISOString(), author: { login: "you" }, repository: { nameWithOwner: "you/bakery-site" } }]
        : [{ number: 17, title: "Elevation graph is upside down", url: "https://example.com/issue/17", updatedAt: new Date().toISOString(), author: { login: "a-hiker" }, repository: { nameWithOwner: "you/trail-app" } }];
      case "tracker_status": return {};
      case "tracker_items": case "import_scan": case "sim_list": case "provider_updates": return [];
      case "update_check": return null;
      case "voice_ready": return false;
      case "git_snapshot": return { top: args.cwd, tree: String(Math.random()) };
      case "git_changes": return PATCH;
      case "pick_folder": return `${HOME}/code/bakery-site`;
      case "browser_eval": return JSON.stringify("ok");
      case "save_image": return "/tmp/picture.png";
      case "browser_open": throw "The in-app browser is part of the downloaded app; a web page cannot hold one.";
      case "map_tile": return null; // the browser fetches them itself
      case "news": throw "the demo uses the letters it came with";
      case "memory_append": case "chat_log": case "notify": case "proc_stdin": case "proc_eof": case "pty_resize": case "pty_close":
      case "browser_bounds": case "browser_nav": case "browser_close": return;
      default: throw NOTE;
    }
  };
  return answer() as T;
}
