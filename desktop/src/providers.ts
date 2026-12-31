// Every backend: how to start it and how to read what it prints. No API keys: each tool uses its own sign-in.
import { Agent, acpProvider } from "./acp";
import catalog from "./acp-agents.json";
import { Host, runAgent } from "./agent";
import { invoke, onProc, uid } from "./api";

export type Ev =
  | { kind: "session"; id: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; text: string; id?: string; detail?: string; diff?: boolean }
  | { kind: "result"; id: string; output: string; failed: boolean } // how the call with this id went
  | { kind: "thought"; text: string }
  | { kind: "context"; used?: number; size?: number } // tokens in the model's window, and its size
  | { kind: "todos"; todos: Todo[] }
  | { kind: "phase"; text: string }
  | { kind: "note"; text: string } // something Harnesser itself has to say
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
  plan?: boolean; // look and plan, change nothing (only where the tool can enforce it: see PLANS)
  allowed?: string[]; // rules you have already approved
  ask?(request: { tool: string; detail: string; why?: string; rules: string[] }): Promise<boolean>; // the tool may stop and ask
};

export type Provider = {
  key: string; label: string; bin: string; color: string; local?: boolean; resumes: boolean;
  models(urls: Turn["urls"]): Promise<Model[]>;
  run(t: Turn, emit: (e: Ev) => void): { done: Promise<void>; stop(): void };
};

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export { EFFORTS };
/** Assistants that can be held to reading only, so "Plan first" is a promise and not a request. */
export const PLANS = new Set(["claude", "codex"]);

const short = (name: string, input: any): string => {
  for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description"]) {
    if (input?.[k]) return `${name}: ${String(input[k]).split("\n")[0].slice(0, 110)}`;
  }
  return name;
};
/** Long output keeps its start and its end: the error is usually at the bottom. */
export const clip = (s: string, n = 4000) => (s.length > n ? `${s.slice(0, n / 2)}\n… ${s.length - n} characters left out …\n${s.slice(-n / 2)}` : s);
const signed = (text: unknown, sign: string) => String(text ?? "").split("\n").map((l) => sign + l).join("\n");
/** What a call was asked to do, in full. Edits read as a diff. */
export function detailOf(input: any): { detail?: string; diff?: boolean } {
  if (!input || typeof input !== "object") return {};
  if (input.command) return { detail: clip(String(input.command)) };
  const edits = input.edits ?? (input.old_string != null ? [input] : null);
  if (Array.isArray(edits)) return { detail: clip(edits.map((e: any) => `${signed(e.old_string, "-")}\n${signed(e.new_string, "+")}`).join("\n@@\n")), diff: true };
  if (input.content != null && (input.file_path ?? input.path)) return { detail: clip(signed(input.content, "+")), diff: true };
  // a path, a pattern or an address alone is already on the row
  return Object.keys(input).length > 1 ? { detail: clip(JSON.stringify(input, null, 2)) } : {};
}
const textOf = (content: any): string => (typeof content === "string" ? content
  : Array.isArray(content) ? content.map((c) => c?.text ?? (c?.type === "image" ? "[image]" : "")).join("\n") : content ? JSON.stringify(content) : "");
/** A tool call: a task list is drawn as one, anything else is a row in the transcript. */
const used = (emit: (e: Ev) => void, name: string, input: any, id?: string) =>
  emit(TODO_TOOL.test(name) ? { kind: "todos", todos: todosOf(input?.todos) } : { kind: "tool", text: short(name, input), id, ...detailOf(input) });
const result = (emit: (e: Ev) => void, id: string | undefined, output: unknown, failed = false) => {
  if (id) emit({ kind: "result", id, output: clip(textOf(output).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trimEnd()), failed });
};
/** Claude and Qwen Code answer a call with a "user" message holding its results. */
const results = (emit: (e: Ev) => void, e: any) => {
  for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b.type === "tool_result") result(emit, b.tool_use_id, b.content, !!b.is_error);
};
const json = (s: string): any => { try { return JSON.parse(s); } catch { return null; } };
const withMemory = (t: Turn) => {
  const first = t.session ? "" : [t.guide, t.memory].filter(Boolean).join("\n\n");
  return first ? `${first}\n\n---\n\n${t.prompt}` : t.prompt;
};

/** Spawn a CLI and feed each JSON line to `line`. */
function cli(bin: string, args: string[], stdin: string, cwd: string, emit: (e: Ev) => void,
             line: (e: any, send: (reply: unknown) => void, eof: () => void) => void, finished: () => boolean) {
  const id = uid();
  let stderr = "", stopped = false, over = () => {};
  const done = new Promise<void>((resolve) => {
    over = resolve;
    onProc(id, (e) => {
      if (stopped) return;
      if (e.kind === "out") {
        const j = json(e.data);
        if (j) line(j, (reply) => invoke("proc_stdin", { id, data: JSON.stringify(reply) + "\n" }), () => invoke("proc_eof", { id }));
      }
      else if (e.kind === "err") stderr = (stderr + e.data + "\n").slice(-1500);
      else if (e.kind === "memory") emit({ kind: "note", text: e.data });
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
    args.push(...(t.plan ? ["--permission-mode", "plan"] : t.yolo ? ["--dangerously-skip-permissions"] : ["--permission-mode", "acceptEdits"]));
    if (t.session) args.push("--resume", t.session);
    if (t.oneShot) args.push("--tools", "", "--no-session-persistence");
    // newer models only keep a task list when asked for it; searching reads the web and changes nothing
    else {
      // planning gets no standing permissions, whatever you have allowed before
      args.push("--allowedTools", "TodoWrite", ...(t.plan ? ["WebSearch"] : t.yolo ? [] : ["WebSearch", ...(t.allowed ?? []).filter((r) => !/^(local|acp):/.test(r) && !r.startsWith("-"))]));
      // what it may not do on its own, it asks about over the same pipe
      if ((!t.yolo || t.plan) && t.ask) args.push("--permission-prompt-tool", "stdio", "--disallowedTools", t.plan ? "AskUserQuestion,ExitPlanMode" : "AskUserQuestion");
    }
    // memory goes with the guide, behind the conversation and not inside the message. Sent over the pipe,
    // because a long memory would not fit on a command line everywhere.
    const system = [t.guide, t.memory].filter(Boolean).join("\n\n");
    const setup = system ? JSON.stringify({ type: "control_request", request_id: "setup", request: { subtype: "initialize", appendSystemPrompt: system } }) + "\n" : "";
    const content = [
      ...t.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
      { type: "text", text: t.prompt },
    ];
    let done = false, window = 0;
    return cli("claude", args, setup + JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n", t.cwd, emit, (e, send, eof) => {
      if (e.type === "control_request" && e.request?.subtype === "can_use_tool") {
        const { tool_name: tool, input, description, permission_suggestions: offers } = e.request;
        const offered: string[] = (offers ?? []).filter((o: any) => o.type === "addRules" && o.behavior === "allow")
          .flatMap((o: any) => o.rules.map((r: any) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)));
        // without a suggestion only a whole tool can be named, which would be far too much for a shell or a file
        const rules = offered.length ? offered : /^(Bash|Write|Edit|MultiEdit|NotebookEdit|Read)$/.test(tool) ? [] : [tool];
        const answer = (ok: boolean) => send({ type: "control_response", response: { subtype: "success", request_id: e.request_id,
          response: ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The user did not allow that. Do something else, or explain what you need." } } });
        const detail = String(input?.command ?? input?.url ?? input?.file_path ?? JSON.stringify(input, null, 2));
        (t.ask ? t.ask({ tool, detail: clip(detail), why: description, rules }) : Promise.resolve(false)).then(answer, () => answer(false));
        return;
      }
      if (e.type === "result") eof(); // it would otherwise wait for another message
      if (e.type === "system" && e.subtype === "init") emit({ kind: "session", id: e.session_id });
      else if (e.type === "stream_event" && e.parent_tool_use_id) return; // a subagent's own words stay with it
      else if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") emit({ kind: "text", text: e.event.delta.text });
      else if (e.type === "stream_event" && e.event?.delta?.type === "thinking_delta") { if (e.event.delta.thinking) emit({ kind: "thought", text: e.event.delta.thinking }); }
      else if (e.type === "stream_event" && (e.event?.content_block?.type === "thinking" || e.event?.type === "message_start")) emit({ kind: "phase", text: "Thinking" });
      else if (e.type === "stream_event" && e.event?.content_block?.type === "tool_use") emit({ kind: "phase", text: "Working" });
      else if (e.type === "assistant" && !e.parent_tool_use_id) { // a subagent keeps a list of its own
        for (const b of e.message?.content ?? []) {
          // loading the list tool is housekeeping
          if (b.type === "tool_use" && !(b.name === "ToolSearch" && /TodoWrite/.test(b.input?.query))) used(emit, b.name, b.input, b.id);
        }
        const u = e.message?.usage;
        if (u) {
          window = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
          emit({ kind: "context", used: window });
        }
      } else if (e.type === "user" && !e.parent_tool_use_id) {
        results(emit, e);
      } else if (e.type === "rate_limit_event") {
        if (e.rate_limit_info?.unifiedWindows) emit({ kind: "limits", windows: e.rate_limit_info.unifiedWindows });
      } else if (e.type === "result") {
        done = true;
        const size = Math.max(0, ...Object.values<any>(e.modelUsage ?? {}).map((m) => m.contextWindow ?? 0));
        if (size) emit({ kind: "context", size });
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
    args.push(...(t.yolo && !t.plan ? ["--dangerously-bypass-approvals-and-sandbox"] : ["-c", `sandbox_mode="${t.oneShot || t.plan ? "read-only" : "workspace-write"}"`]));
    // memory is given as developer instructions, which the conversation keeps. Windows can't take that much
    // on a command line, so there it still opens the first message.
    const windows = navigator.userAgent.includes("Windows");
    const system = t.session ? "" : [t.guide, t.memory].filter(Boolean).join("\n\n");
    if (system && !windows) args.push("-c", `developer_instructions=${JSON.stringify(system)}`);
    for (const i of t.images) args.push("-i", i.path);
    if (t.images.length) args.push("--");
    if (t.session) args.push(t.session);
    args.push("-");
    let done = false;
    const warning = (m: string) => /model metadata for|fallback metadata/i.test(m);
    const started = new Set<string>();
    const call = (it: any) => {
      if (started.has(it.id)) return;
      if (it.type === "command_execution") emit({ kind: "tool", text: short("shell", it), id: it.id, ...detailOf({ command: it.command }) });
      else if (it.type === "mcp_tool_call") emit({ kind: "tool", text: `mcp_tool_call: ${it.tool ?? ""}`, id: it.id, ...detailOf(it.arguments) });
      else return;
      started.add(it.id);
    };
    return cli("codex", args, windows ? withMemory(t) : t.prompt, t.cwd, emit, (e) => {
      const it = e.item ?? {};
      if (e.type === "thread.started") emit({ kind: "session", id: e.thread_id });
      else if (it.type === "todo_list") emit({ kind: "todos", todos: todosOf(it.items) });
      else if (e.type === "item.started") { emit({ kind: "phase", text: it.type === "reasoning" ? "Thinking" : "Working" }); call(it); }
      else if (e.type === "item.completed") {
        call(it);
        if (it.type === "agent_message") emit({ kind: "text", text: it.text + "\n\n" });
        else if (it.type === "reasoning") { if (it.text) emit({ kind: "thought", text: it.text + "\n\n" }); }
        else if (it.type === "command_execution") result(emit, it.id, it.aggregated_output, !!it.exit_code);
        else if (it.type === "mcp_tool_call") result(emit, it.id, it.result?.content ?? it.error?.message, it.status === "failed");
        else if (it.type === "file_change") emit({ kind: "tool", text: "edit: " + (it.changes ?? []).map((c: any) => c.path).join(", "), detail: (it.changes ?? []).map((c: any) => `${c.kind ?? "update"} ${c.path}`).join("\n") });
        else if (it.type === "web_search") emit({ kind: "tool", text: `web_search: ${it.query ?? ""}` });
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
      else if (e.type === "tool_use") used(emit, e.tool_name, e.parameters, e.tool_id);
      else if (e.type === "tool_result") result(emit, e.tool_id, e.output ?? e.error?.message, e.status === "error");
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
      else if (e.type === "tool_use") {
        used(emit, p.tool ?? "tool", p.state?.input, p.callID);
        if (p.state?.status === "completed" || p.state?.status === "error") result(emit, p.callID, p.state.output ?? p.state.error, p.state.status === "error");
      }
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
      else if (e.type === "stream_event" && e.event?.delta?.type === "thinking_delta") { if (e.event.delta.thinking) emit({ kind: "thought", text: e.event.delta.thinking }); }
      else if (e.type === "user") results(emit, e);
      else if (e.type === "assistant") {
        for (const b of e.message?.content ?? []) {
          if (b.type === "tool_use") used(emit, b.name, b.input, b.id);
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

/** Aider speaks no protocol: it is given one message and what it prints is the reply. */
const aider: Provider = {
  key: "aider", label: "Aider", bin: "aider", color: "#14b014", resumes: false,
  async models() { return [["", "Default", []]]; },
  run(t, emit) {
    const id = uid();
    const args = ["--message", withMemory(t), "--yes-always", "--no-pretty", "--no-stream", "--no-check-update", "--no-detect-urls",
                  ...(t.yolo ? [] : ["--no-suggest-shell-commands"]), ...(t.model ? ["--model", t.model] : [])];
    let got = false, stopped = false, stderr = "", over = () => {};
    const done = new Promise<void>((resolve) => {
      over = resolve;
      onProc(id, (e) => {
        if (stopped) return;
        if (e.kind === "out") { got = true; emit({ kind: "text", text: e.data + "\n" }); }
        else if (e.kind === "err") stderr = (stderr + e.data + "\n").slice(-1500);
        else if (e.kind === "memory") emit({ kind: "note", text: e.data });
        else {
          if (e.data !== "0" || !got) emit({ kind: "error", text: stderr.trim() || "Aider exited without a reply" });
          resolve();
        }
      });
      invoke("proc_start", { id, bin: "aider", args, stdin: "", cwd: t.cwd }).catch((err) => { emit({ kind: "error", text: String(err) }); resolve(); });
    });
    return { done, stop: () => { stopped = true; invoke("proc_kill", { id }); over(); } };
  },
};

export const PROVIDERS: Record<string, Provider> =
  Object.fromEntries([claude, codex, gemini, antigravity, opencode, ollama, qwen, lmstudio, aider].map((p) => [p.key, p]));
/** The ones with their own adapter: always listed, installed or not. */
export const BUILT_IN = new Set(Object.keys(PROVIDERS));

/** Programs found on this computer (state.ts fills it in once they have been looked for). */
let found: string[] = [];
export const foundPrograms = (bins: string[]) => { found = bins; };

const HUES = ["#e0699b", "#5ab0d6", "#c9a227", "#7fbf6a", "#b58ad9", "#e08a54", "#4fb8a8", "#8fa0e8"];
const register = (a: Agent, at: number) => {
  PROVIDERS[a.key] = acpProvider(a, () => a.bins.find((b) => found.includes(b)) ?? a.bins[0], HUES[at % HUES.length], { clip, detailOf });
  AGENTS[a.key] = a;
};
/** Every agent reached over the Agent Client Protocol, by key. */
export const AGENTS: Record<string, Agent> = {};
(catalog as unknown as Agent[]).forEach(register);

/** `"/opt/my agent/bin" --acp` as its parts. */
export const words = (command: string) => [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

export type CustomAgent = { key: string; label: string; command: string };
/** Agents of your own, on top of the catalogue: any command that speaks the protocol. */
export function customAgents(list: CustomAgent[]) {
  for (const key of Object.keys(AGENTS)) if (AGENTS[key].custom) { delete AGENTS[key]; delete PROVIDERS[key]; }
  list.forEach((c, i) => {
    const [bin, ...args] = words(c.command);
    if (bin && c.key.startsWith("x-")) register({ key: c.key, label: c.label, bins: [bin], args, install: "", signin: bin, custom: true }, i + 3);
  });
}
