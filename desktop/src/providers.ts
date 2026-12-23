// Every backend: how to start it and how to read what it prints. No API keys: each tool uses its own sign-in.
import { Host, runAgent } from "./agent";
import { invoke, onProc, uid } from "./api";

export type Ev =
  | { kind: "session"; id: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; text: string }
  | { kind: "todos"; todos: Todo[] }
  | { kind: "phase"; text: string }
  | { kind: "limits"; windows: Record<string, { utilization?: number; resetsAt?: number }> }
  | { kind: "usage"; input: number; output: number; cost?: number }
  | { kind: "error"; text: string };

export type Todo = { text: string; active?: string; status: "pending" | "in_progress" | "completed" };
/** The tools each CLI keeps its task list with. They all send the whole list every time. */
const TODO_TOOL = /^(todo_?write|write_todos)$/i;
export function todosOf(list: any): Todo[] {
  return (Array.isArray(list) ? list : []).slice(0, 60).map((t: any): Todo => ({
    text: String(t.content ?? t.text ?? t.description ?? "").slice(0, 200), active: t.activeForm ? String(t.activeForm).slice(0, 200) : undefined,
    status: t.completed || /^(completed|done|cancelled)$/.test(t.status) ? "completed" : t.status === "in_progress" ? "in_progress" : "pending",
  })).filter((t) => t.text);
}
/** A tool call: a task list is drawn as one, anything else is a line in the transcript. */
const used = (emit: (e: Ev) => void, name: string, input: any) =>
  emit(TODO_TOOL.test(name) ? { kind: "todos", todos: todosOf(input?.todos) } : { kind: "tool", text: short(name, input) });

export type Model = [id: string, label: string, efforts?: string[]];

export type Turn = {
  prompt: string; model: string; effort: string; session: string; cwd: string; yolo: boolean;
  memory: string; images: { path: string; data: string; mime: string }[];
  urls: { ollama: string; lmstudio: string };
  guide?: string; // how to write for this app
  oneShot?: boolean; // a throwaway request (chat titles): no tools, nothing kept
  host?: Host; // set in coding chats: local models then work as agents
  context?: number; // tokens a local model is given
  fast?: boolean; // the quicker, costlier tier, where there is one
};

export type Provider = {
  key: string; label: string; bin: string; color: string; local?: boolean; resumes: boolean;
  models(urls: Turn["urls"]): Promise<Model[]>;
  run(t: Turn, emit: (e: Ev) => void): { done: Promise<void>; stop(): void };
};

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export { EFFORTS };

const short = (name: string, input: any): string => {
  for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description"]) {
    if (input?.[k]) return `${name}: ${String(input[k]).split("\n")[0].slice(0, 110)}`;
  }
  return name;
};
const json = (s: string): any => { try { return JSON.parse(s); } catch { return null; } };
const withMemory = (t: Turn) => {
  const first = t.session ? "" : [t.guide, t.memory].filter(Boolean).join("\n\n");
  return first ? `${first}\n\n---\n\n${t.prompt}` : t.prompt;
};

/** Spawn a CLI and feed each JSON line to `line`. */
function cli(bin: string, args: string[], stdin: string, cwd: string, emit: (e: Ev) => void,
             line: (e: any) => void, finished: () => boolean) {
  const id = uid();
  let stderr = "", stopped = false, over = () => {};
  const done = new Promise<void>((resolve) => {
    over = resolve;
    onProc(id, (e) => {
      if (stopped) return;
      if (e.kind === "out") { const j = json(e.data); if (j) line(j); }
      else if (e.kind === "err") stderr = (stderr + e.data + "\n").slice(-1500);
      else {
        if (!finished()) emit({ kind: "error", text: stderr.trim() || `${bin} exited without a reply` });
        resolve();
      }
    });
    invoke("proc_start", { id, bin, args, stdin, cwd }).catch((err) => { emit({ kind: "error", text: String(err) }); resolve(); });
  });
  return { done, stop: () => { stopped = true; invoke("proc_kill", { id }); over(); } };
}

export const CLAUDE_MODELS: Model[] = [["claude-fable-5-2", "Fable 5.2"], ["claude-opus-5-6", "Opus 5.6"],
  ["claude-sonnet-5-6", "Sonnet 5.6"], ["claude-haiku-5-5", "Haiku 5.5"]];

const claude: Provider = {
  key: "claude", label: "Claude", bin: "claude", color: "#d97757", resumes: true,
  async models() { return CLAUDE_MODELS; },
  run(t, emit) {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
                  "--input-format", "stream-json"];
    if (t.model) args.push("--model", t.model);
    if (t.effort) args.push("--effort", t.effort);
    args.push(...(t.yolo ? ["--dangerously-skip-permissions"] : ["--permission-mode", "acceptEdits"]));
    if (t.session) args.push("--resume", t.session);
    if (t.oneShot) args.push("--tools", "", "--no-session-persistence");
    // newer models only keep a task list when asked for it; searching reads the web and changes nothing
    else args.push("--allowedTools", t.yolo ? "TodoWrite" : "WebSearch,TodoWrite");
    if (t.guide) args.push("--append-system-prompt", t.guide);
    const content = [
      ...t.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
      { type: "text", text: withMemory({ ...t, guide: "" }) },
    ];
    let done = false;
    return cli("claude", args, JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n", t.cwd, emit, (e) => {
      if (e.type === "system" && e.subtype === "init") emit({ kind: "session", id: e.session_id });
      else if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") emit({ kind: "text", text: e.event.delta.text });
      else if (e.type === "stream_event" && (e.event?.content_block?.type === "thinking" || e.event?.type === "message_start")) emit({ kind: "phase", text: "Thinking" });
      else if (e.type === "stream_event" && e.event?.content_block?.type === "tool_use") emit({ kind: "phase", text: "Working" });
      else if (e.type === "assistant" && !e.parent_tool_use_id) { // a subagent keeps a list of its own
        for (const b of e.message?.content ?? []) {
          // loading the list tool is housekeeping
          if (b.type === "tool_use" && !(b.name === "ToolSearch" && /TodoWrite/.test(b.input?.query))) used(emit, b.name, b.input);
        }
      } else if (e.type === "rate_limit_event") {
        if (e.rate_limit_info?.unifiedWindows) emit({ kind: "limits", windows: e.rate_limit_info.unifiedWindows });
      } else if (e.type === "result") {
        done = true;
        if (e.is_error) emit({ kind: "error", text: e.result || "Claude failed" });
        else {
          const u = e.usage ?? {};
          emit({ kind: "usage", input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
                 output: u.output_tokens ?? 0, cost: e.total_cost_usd });
        }
      }
    }, () => done);
  },
};

const codex: Provider = {
  key: "codex", label: "Codex", bin: "codex", color: "#74aa9c", resumes: true,
  async models() {
    const raw = json(await invoke<string>("proc_capture", { bin: "codex", args: ["debug", "models"] }).catch(() => ""));
    const list: Model[] = (raw?.models ?? [])
      .filter((m: any) => (m.visibility ?? "list") === "list")
      .map((m: any) => [m.slug, m.display_name ?? m.slug, m.supported_reasoning_levels?.map((l: any) => l.effort ?? l)]);
    return [["", "Default (from config.toml)"], ...list];
  },
  run(t, emit) {
    const args = ["exec", ...(t.session ? ["resume"] : []), "--json", "--skip-git-repo-check"];
    if (t.model) args.push("-m", t.model);
    if (t.effort) args.push("-c", `model_reasoning_effort="${t.effort}"`);
    if (t.fast) args.push("-c", 'service_tier="fast"');
    args.push(...(t.yolo ? ["--dangerously-bypass-approvals-and-sandbox"] : ["-c", `sandbox_mode="${t.oneShot ? "read-only" : "workspace-write"}"`]));
    for (const i of t.images) args.push("-i", i.path);
    if (t.images.length) args.push("--");
    if (t.session) args.push(t.session);
    args.push("-");
    let done = false;
    const warning = (m: string) => /model metadata for|fallback metadata/i.test(m);
    return cli("codex", args, withMemory(t), t.cwd, emit, (e) => {
      const it = e.item ?? {};
      if (e.type === "thread.started") emit({ kind: "session", id: e.thread_id });
      else if (it.type === "todo_list") emit({ kind: "todos", todos: todosOf(it.items) });
      else if (e.type === "item.started") emit({ kind: "phase", text: it.type === "reasoning" ? "Thinking" : "Working" });
      else if (e.type === "item.completed") {
        if (it.type === "agent_message") emit({ kind: "text", text: it.text + "\n\n" });
        else if (it.type === "command_execution") emit({ kind: "tool", text: short("shell", it) });
        else if (it.type === "file_change") emit({ kind: "tool", text: "edit: " + (it.changes ?? []).map((c: any) => c.path).join(", ") });
        else if (it.type === "mcp_tool_call" || it.type === "web_search") emit({ kind: "tool", text: `${it.type}: ${it.tool ?? it.query ?? ""}` });
      } else if (e.type === "turn.completed") {
        done = true;
        emit({ kind: "usage", input: e.usage?.input_tokens ?? 0, output: e.usage?.output_tokens ?? 0 });
      } else if (e.type === "turn.failed" || e.type === "error") {
        const m = e.message ?? e.error?.message ?? "Codex failed";
        if (!warning(m) && !done) { done = true; emit({ kind: "error", text: m }); }
      }
    }, () => done);
  },
};

const gemini: Provider = {
  key: "gemini", label: "Gemini", bin: "gemini", color: "#4f8df7", resumes: false,
  async models() { return [["", "Default", []]]; },
  run(t, emit) {
    const args = ["-o", "stream-json", "--approval-mode", t.yolo ? "yolo" : "auto_edit"];
    if (t.model) args.push("-m", t.model);
    const prompt = withMemory(t) + t.images.map((i) => ` @${i.path}`).join("");
    let done = false;
    return cli("gemini", args, prompt, t.cwd, emit, (e) => {
      if (e.type === "message" && e.role === "assistant") emit({ kind: "text", text: e.content ?? "" });
      else if (e.type === "tool_use") used(emit, e.tool_name, e.parameters);
      else if (e.type === "result") {
        done = true;
        if (e.status !== "success") emit({ kind: "error", text: JSON.stringify(e.error ?? e).slice(0, 400) });
      }
    }, () => done);
  },
};

const antigravity: Provider = {
  key: "antigravity", label: "Antigravity", bin: "agy", color: "#34c3a6", resumes: true,
  async models() {
    const out = await invoke<string>("proc_capture", { bin: "agy", args: ["models"] }).catch(() => "");
    const rows = out.split("\n").filter((l) => l.includes("\t")).map((l) => l.split("\t").map((s) => s.trim()) as [string, string]);
    // agy lists every model once per effort ("gemini-helium-high"): show one row with the levels on a slider
    const found = new Map<string, Model>();
    for (const [slug, label] of rows) {
      const level = slug.match(/-(low|medium|high|xhigh|max)$/)?.[1];
      const id = level ? slug.slice(0, -level.length - 1) : slug;
      const row = found.get(id) ?? [id, label.replace(/ \((Low|Medium|High|XHigh|Max)\)$/, ""), [] as string[]];
      if (level) row[2]!.push(level);
      row[2]!.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
      found.set(id, row);
    }
    return found.size ? [...found.values()] : [["", "Default (sign in: run agy in a terminal pane)", []]];
  },
  run(t, emit) {
    const args = ["--output-format", "stream-json", ...(t.yolo ? ["--dangerously-skip-permissions"] : ["--mode", "accept-edits"])];
    // the effort is part of agy's model name; older chats already carry it
    const bare = t.model && !/-(low|medium|high|xhigh|max)$/.test(t.model);
    if (t.model) args.push("--model", bare ? `${t.model}-${t.effort || "medium"}` : t.model);
    if (t.session) args.push("--conversation", t.session);
    args.push(`--prompt=${withMemory(t)}${t.images.map((i) => `\nImage file: ${i.path}`).join("")}`);
    let done = false, streamed = false;
    return cli("agy", args, "", t.cwd, emit, (e) => {
      if (e.event === "result") {
        done = true;
        const r = e.result ?? {};
        if (r.conversation_id) emit({ kind: "session", id: r.conversation_id });
        if (r.status === "ERROR") emit({ kind: "error", text: r.error });
        else {
          if (!streamed && r.response) emit({ kind: "text", text: r.response });
          emit({ kind: "usage", input: r.usage?.input_tokens ?? 0, output: r.usage?.output_tokens ?? 0 });
        }
      } else {
        const d = e[e.event]?.delta ?? e.delta;
        if (typeof d === "string" && d) { streamed = true; emit({ kind: "text", text: d }); }
      }
    }, () => done);
  },
};

const opencode: Provider = {
  key: "opencode", label: "OpenCode", bin: "opencode", color: "#f5b942", resumes: true,
  async models() {
    const out = await invoke<string>("proc_capture", { bin: "opencode", args: ["models"] }).catch(() => "");
    return out.split(/\s+/).filter((m) => /^[\w.-]+\/[\w.:/-]+$/.test(m)).map((m) => [m, m] as Model);
  },
  run(t, emit) {
    const args = ["run", "--format", "json"];
    if (t.model) args.push("-m", t.model);
    if (t.session) args.push("-s", t.session);
    if (t.effort) args.push("--variant", t.effort);
    if (t.yolo) args.push("--auto");
    for (const i of t.images) args.push(`--file=${i.path}`);
    let got = false, failed = false, sid = "";
    return cli("opencode", args, withMemory(t), t.cwd, emit, (e) => {
      if (e.sessionID && !sid) { sid = e.sessionID; emit({ kind: "session", id: sid }); }
      const p = e.part ?? {};
      if (e.type === "text") { got = true; emit({ kind: "text", text: p.text ?? "" }); }
      else if (e.type === "tool_use") used(emit, p.tool ?? "tool", p.state?.input);
      else if (e.type === "step_finish") emit({ kind: "usage", input: p.tokens?.input ?? 0, output: p.tokens?.output ?? 0 });
      else if (e.type === "error") { failed = true; emit({ kind: "error", text: JSON.stringify(e.error).slice(0, 400) }); }
    }, () => got || failed);
  },
};

const qwen: Provider = {
  key: "qwen", label: "Qwen Code", bin: "qwen", color: "#a970ff", resumes: true,
  async models(urls) { return ollama.models(urls); },
  run(t, emit) {
    const args = ["-o", "stream-json", "--include-partial-messages", "--approval-mode", t.yolo ? "yolo" : "auto-edit"];
    if (t.model) args.push("-m", t.model);
    if (t.session) args.push("-r", t.session);
    let done = false, streamed = false;
    return cli("qwen", args, withMemory(t) + t.images.map((i) => ` @${i.path}`).join(""), t.cwd, emit, (e) => {
      if (e.type === "system" && e.subtype === "init") emit({ kind: "session", id: e.session_id });
      else if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") { streamed = true; emit({ kind: "text", text: e.event.delta.text }); }
      else if (e.type === "assistant") {
        for (const b of e.message?.content ?? []) {
          if (b.type === "tool_use") used(emit, b.name, b.input);
          else if (b.type === "text" && !streamed && !b.text.startsWith("[API Error")) emit({ kind: "text", text: b.text });
        }
        streamed = false;
      } else if (e.type === "result") {
        done = true;
        if (e.is_error) emit({ kind: "error", text: e.error?.message ?? "Qwen failed" });
      }
    }, () => done);
  },
};

/** Ollama and LM Studio: local HTTP servers. In coding chats our own agent gives them tools. */
function local(key: "ollama" | "lmstudio", label: string, color: string, bin: string): Provider {
  const openai = key === "lmstudio";
  return {
    key, label, bin, color, local: true, resumes: false,
    async models(urls) {
      const raw = json(await invoke<string>("http_get", { url: urls[key] + (openai ? "/v1/models" : "/api/tags") }).catch(() => ""));
      const names: string[] = openai ? (raw?.data ?? []).map((m: any) => m.id) : (raw?.models ?? []).map((m: any) => m.name);
      return names.filter((n) => !n.includes("embed")).map((n) => [n, n, []] as Model);
    },
    run(t, emit) {
      if (t.host && !t.oneShot) return runAgent(openai, t, t.host, emit);
      const id = uid();
      const user: any = { role: "user", content: t.prompt };
      if (t.images.length && !openai) user.images = t.images.map((i) => i.data);
      if (t.images.length && openai) {
        user.content = [...t.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } })),
                        { type: "text", text: t.prompt }];
      }
      const system = [t.guide, t.memory].filter(Boolean).join("\n\n");
      const messages = [...(system ? [{ role: "system", content: system }] : []), user];
      const body = JSON.stringify({ model: t.model, messages, stream: true });
      let got = false, failed = false, stopped = false, over = () => {};
      const done = new Promise<void>((resolve) => {
        over = resolve;
        onProc(id, (e) => {
          if (stopped) return;
          if (e.kind === "out") {
            const line = openai ? e.data.replace(/^data:\s*/, "") : e.data;
            const j = json(line);
            const text = openai ? j?.choices?.[0]?.delta?.content : j?.message?.content;
            if (text) { got = true; emit({ kind: "text", text }); }
            if (j?.error) { failed = true; emit({ kind: "error", text: j.error.message ?? j.error }); }
            if (j?.done) emit({ kind: "usage", input: j.prompt_eval_count ?? 0, output: j.eval_count ?? 0 });
          } else if (e.kind === "err") { failed = true; emit({ kind: "error", text: `${e.data}\nIs ${label}'s server running?` }); }
          else {
            if (!got && !failed) emit({ kind: "error", text: `${label} returned no text` });
            resolve();
          }
        });
        const url = t.urls[key] + (openai ? "/v1/chat/completions" : "/api/chat");
        invoke("http_stream", { id, url, body }).catch((err) => { emit({ kind: "error", text: String(err) }); resolve(); });
      });
      return { done, stop: () => { stopped = true; invoke("proc_kill", { id }); over(); } };
    },
  };
}

const ollama = local("ollama", "Ollama", "#d9d9d9", "ollama");
const lmstudio = local("lmstudio", "LM Studio", "#8b8fe8", "lms");

export const PROVIDERS: Record<string, Provider> =
  Object.fromEntries([claude, codex, gemini, antigravity, opencode, ollama, qwen, lmstudio].map((p) => [p.key, p]));
