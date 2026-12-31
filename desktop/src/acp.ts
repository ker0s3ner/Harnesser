// One client for every agent that speaks the Agent Client Protocol (agentclientprotocol.com): JSON-RPC, one
// message per line, over the agent's own input and output. Each reply starts the agent, resumes or opens its
// session, sends the prompt and stops it again, the same way the other assistants are run.
import { invoke, onProc, uid } from "./api";
import type { Ev, Model, Provider, Turn } from "./providers";

export type Agent = { key: string; label: string; bins: string[]; args: string[]; env?: Record<string, string>; install: string; signin: string; custom?: boolean };

const KEY = "harnesser.acp.models";
const seen = (): Record<string, Model[]> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "") || {}; } catch { return {}; } };

type Choice = { id: string; name: string };
/** The models a session offers: newer agents list them as a setting, older ones as `models`. */
export function modelsOf(session: any): { option?: string; list: Choice[] } {
  const option = (session?.configOptions ?? []).find((o: any) => o.type === "select" && (o.category === "model" || o.id === "model"));
  if (option) {
    const flat = (option.options ?? []).flatMap((o: any) => o.options ?? [o]); // some group them
    return { option: option.id, list: flat.map((o: any) => ({ id: String(o.value), name: String(o.name ?? o.value) })) };
  }
  return { list: (session?.models?.availableModels ?? []).map((m: any) => ({ id: String(m.modelId), name: String(m.name ?? m.modelId) })) };
}

/** The mode that lets an agent work unasked, if it has one. */
export const freeMode = (session: any): string | undefined =>
  (session?.modes?.availableModes ?? []).find((m: any) => /yolo|bypass|full.?access|auto.?(approve|pilot)|dangerous/i.test(`${m.id} ${m.name}`))?.id;

/** Which option answers a permission request. "Always" answers are only used when nothing narrower exists. */
export function pickOption(options: any[], allow: boolean): string | undefined {
  const kinds = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const k of kinds) { const o = (options ?? []).find((x: any) => x.kind === k); if (o) return o.optionId; }
}

/** A finished or running tool call's content, as the text shown under its row. */
export function outputOf(call: any): { text: string; diff: boolean } {
  let diff = false;
  const parts = (call.content ?? []).map((c: any) => {
    if (c.type === "diff") {
      diff = true;
      const signed = (s: string | null | undefined, sign: string) => (s ? s.replace(/\n$/, "").split("\n").map((l) => sign + l).join("\n") : "");
      return [`--- ${c.path}`, signed(c.oldText, "-"), signed(c.newText, "+")].filter(Boolean).join("\n");
    }
    return c.type === "content" ? c.content?.text ?? "" : "";
  }).filter(Boolean);
  const raw = call.rawOutput;
  return { text: parts.join("\n") || (typeof raw === "string" ? raw : raw ? JSON.stringify(raw, null, 2) : ""), diff };
}

type Wire = {
  call(method: string, params: unknown): Promise<any>;
  notify(method: string, params: unknown): void;
  close(): void;
};
type Handlers = { update(u: any): void; permission(params: any): Promise<string | undefined>; lost(why: string): void; note(text: string): void };

/** Starts the agent and speaks JSON-RPC to it. */
function connect(agent: Agent, bin: string, cwd: string, on: Handlers): Wire {
  const id = uid();
  let next = 1, closed = false, stderr = "";
  const waiting = new Map<number, { ok(r: any): void; no(e: Error): void }>();
  const send = (message: object) => { if (!closed) void invoke("proc_stdin", { id, data: JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n" }); };
  const fail = (why: string) => {
    for (const w of waiting.values()) w.no(new Error(why));
    waiting.clear();
  };
  onProc(id, (e) => {
    if (closed) return;
    if (e.kind === "memory") return on.note(e.data);
    if (e.kind === "err") { stderr = (stderr + e.data + "\n").slice(-1500); return; }
    if (e.kind === "exit") {
      const why = stderr.trim() || `${bin} stopped without a reply`;
      fail(why);
      return on.lost(why);
    }
    let m: any;
    try { m = JSON.parse(e.data); } catch { return; } // a banner or a log line
    if (m.method && m.id !== undefined) {
      if (m.method === "session/request_permission") {
        on.permission(m.params).then((optionId) => send({ id: m.id, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } }));
      } else send({ id: m.id, error: { code: -32601, message: "Harnesser does not offer that" } });
    } else if (m.method === "session/update") on.update(m.params?.update ?? {});
    else if (m.id !== undefined) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (!w) return;
      if (m.error) {
        const needsSignIn = m.error.code === -32000 || /auth|sign.?in|log.?in|api.?key/i.test(m.error.message ?? "");
        w.no(new Error(`${m.error.message ?? "Request failed"}${m.error.data?.details ? `: ${m.error.data.details}` : ""}${needsSignIn ? `\nSign in by running \`${agent.signin}\` in a terminal.` : ""}`));
      } else w.ok(m.result ?? {});
    }
  });
  const started = invoke("acp_start", { id, bin, args: agent.args, env: agent.env ?? {}, cwd });
  started.catch((e) => { fail(String(e)); on.lost(String(e)); });
  return {
    call: (method, params) => new Promise((ok, no) => {
      const n = next++;
      waiting.set(n, { ok, no });
      started.then(() => send({ id: n, method, params }), (e) => no(new Error(String(e))));
    }),
    notify: (method, params) => void started.then(() => send({ method, params })).catch(() => {}),
    close: () => { if (closed) return; closed = true; fail("stopped"); void invoke("proc_kill", { id }); },
  };
}

const INIT = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "harnesser", title: "Harnesser", version: "1.1.0" } };

/** `installed` says which of the agent's program names is on this computer. */
export function acpProvider(agent: Agent, installed: () => string, color: string,
                            tools: { clip(s: string): string; detailOf(input: any): { detail?: string; diff?: boolean } }): Provider {
  return {
    key: agent.key, label: agent.label, color, resumes: true,
    get bin() { return installed(); },
    // listing models would start every agent at every launch, so they are remembered from the last reply
    async models() { return [["", "Default", []], ...(seen()[agent.key] ?? [])] as Model[]; },
    run(t: Turn, emit: (e: Ev) => void) {
      let answering = false, stopped = false, sessionId = "", wire: Wire | null = null, over = () => {};
      const calls = new Map<string, { title: string; done: boolean; last: any }>();
      const tool = (u: any) => {
        const call = calls.get(u.toolCallId) ?? { title: "", done: false, last: {} };
        call.last = { ...call.last, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)) };
        if (!calls.has(u.toolCallId)) {
          calls.set(u.toolCallId, call);
          call.title = u.title || u.kind || "tool";
          const input = tools.detailOf(call.last.rawInput);
          const out = outputOf(call.last);
          emit({ kind: "tool", text: `${call.last.kind && call.last.kind !== "other" ? `${call.last.kind}: ` : ""}${call.title}`.slice(0, 130), id: u.toolCallId,
                 ...(out.diff ? { detail: tools.clip(out.text), diff: true } : input) });
        }
        if (!call.done && (u.status === "completed" || u.status === "failed")) {
          call.done = true;
          emit({ kind: "result", id: u.toolCallId, output: tools.clip(outputOf(call.last).text), failed: u.status === "failed" });
        }
      };
      const update = (u: any) => {
        if (!answering || stopped) return; // loading a session replays its history first
        const text = u.content?.type === "text" ? u.content.text : "";
        if (u.sessionUpdate === "agent_message_chunk" && text) emit({ kind: "text", text });
        else if (u.sessionUpdate === "agent_thought_chunk" && text) emit({ kind: "thought", text });
        else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") tool(u);
        else if (u.sessionUpdate === "plan") {
          emit({ kind: "todos", todos: (u.entries ?? []).slice(0, 60).map((p: any) => ({ text: String(p.content).slice(0, 200), status: p.status === "completed" ? "completed" : p.status === "in_progress" ? "in_progress" : "pending" })) });
        } else if (u.sessionUpdate === "usage_update") emit({ kind: "context", used: u.used, size: u.size });
      };
      const permission = async (params: any) => {
        const call = { ...calls.get(params.toolCall?.toolCallId)?.last, ...params.toolCall };
        const detail = String(call.rawInput?.command ?? call.title ?? call.rawInput?.path ?? JSON.stringify(call.rawInput ?? {}));
        // an agent's "other" covers anything at all, so that is never allowed for longer than once
        const rules = call.kind && !/^(execute|other)$/.test(call.kind) ? [`acp:${agent.key}:${call.kind}`] : [];
        const ok = t.yolo || (t.ask ? await t.ask({ tool: call.kind === "execute" ? "run" : call.title || "a tool", detail: tools.clip(detail), rules }).catch(() => false) : false);
        return stopped ? undefined : pickOption(params.options, ok);
      };

      const done = new Promise<void>((resolve) => {
        over = resolve;
        const go = async () => {
          wire = connect(agent, installed(), t.cwd, { update, permission, lost: () => {}, note: (text) => emit({ kind: "note", text }) });
          const hello = await wire.call("initialize", INIT);
          const can = hello.agentCapabilities ?? {};
          const resume = !!can.sessionCapabilities?.resume;
          let session: any;
          if (t.session && (resume || can.loadSession)) {
            session = await wire.call(resume ? "session/resume" : "session/load", { sessionId: t.session, cwd: t.cwd, mcpServers: [] });
            sessionId = t.session;
          } else {
            // a chat that expected to resume and can't gets a new session without the earlier messages
            session = await wire.call("session/new", { cwd: t.cwd, mcpServers: [] });
            sessionId = session.sessionId;
          }
          // only a session that can be picked up again is worth keeping: otherwise the chat sends the history
          if (!t.oneShot && (resume || can.loadSession)) emit({ kind: "session", id: sessionId });

          const models = modelsOf(session);
          if (models.list.length) {
            localStorage.setItem(KEY, JSON.stringify({ ...seen(), [agent.key]: models.list.map((m) => [m.id, m.name, []]) }));
            dispatchEvent(new CustomEvent("models", { detail: agent.key }));
          }
          if (t.model && models.list.some((m) => m.id === t.model)) {
            await (models.option ? wire.call("session/set_config_option", { sessionId, configId: models.option, value: t.model })
                                 : wire.call("session/set_model", { sessionId, modelId: t.model }));
          }
          const free = t.yolo && freeMode(session);
          if (free) await wire.call("session/set_mode", { sessionId, modeId: free }).catch(() => {});

          const images = t.images.length && can.promptCapabilities?.image
            ? t.images.map((i) => ({ type: "image", mimeType: i.mime, data: i.data }))
            : t.images.map((i) => ({ type: "text", text: `Image file: ${i.path}` }));
          const system = t.session ? "" : [t.guide, t.memory].filter(Boolean).join("\n\n");
          answering = true;
          const reply = await wire.call("session/prompt", { sessionId, prompt: [{ type: "text", text: system ? `${system}\n\n---\n\n${t.prompt}` : t.prompt }, ...images] });
          if (reply.usage) emit({ kind: "usage", input: reply.usage.inputTokens ?? 0, output: reply.usage.outputTokens ?? 0 });
          if (reply.stopReason === "refusal") emit({ kind: "error", text: `${agent.label} declined to answer` });
          else if (reply.stopReason === "max_tokens" || reply.stopReason === "max_turn_requests") emit({ kind: "error", text: `${agent.label} stopped early: ${reply.stopReason.replace(/_/g, " ")}` });
        };
        go().catch((e) => { if (!stopped) emit({ kind: "error", text: String(e.message ?? e) }); })
            .finally(() => { wire?.close(); resolve(); });
      });
      return {
        done,
        stop: () => {
          stopped = true;
          if (sessionId) wire?.notify("session/cancel", { sessionId });
          // a moment to wind down, then it is ended whether it listened or not
          setTimeout(() => wire?.close(), 400);
          over();
        },
      };
    },
  };
}
