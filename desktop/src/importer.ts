// Chats from elsewhere: ChatGPT, Claude and Gemini export files, and the logs Claude Code and Codex keep here.
// No imports, so it can be tested on its own.

export type Turn = { role: "user" | "assistant"; text: string; at?: number };
export type Imported = { id: string; title: string; source: Source; updated: number; messages: Turn[]; cwd?: string; session?: string };
export type Source = "ChatGPT" | "Claude" | "Gemini" | "Claude Code" | "Codex" | "Other";

const LONG = 20_000;
const clip = (s: string) => (s.length > LONG ? s.slice(0, LONG) + "\n\n[cut off on import]" : s);
const ms = (v: unknown): number => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) || 0 : 0);
const key = (...parts: unknown[]) => "i" + parts.join("").replace(/[^a-z0-9]/gi, "").slice(0, 60);
/** A short, stable stand-in for files that give their conversations no id. */
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const headline = (title: unknown, messages: Turn[]) =>
  (String(title ?? "").trim() || messages.find((m) => m.role === "user")?.text.trim() || "Imported chat").split("\n")[0].slice(0, 60);
/** Text out of a string, or a list of blocks of which only the written ones count. */
const words = (content: any): string =>
  typeof content === "string" ? content : Array.isArray(content)
    ? content.map((b) => (typeof b === "string" ? b : /^(text|input_text|output_text)$/.test(b?.type) ? b.text : "")).filter(Boolean).join("\n\n") : "";

function chat(source: Source, id: unknown, title: unknown, messages: Turn[], updated: number): Imported | null {
  const kept = messages.filter((m) => m.text.trim()).map((m) => ({ ...m, text: clip(m.text) }));
  if (!kept.length) return null;
  return { id: key(source, id ?? hash(String(title) + kept[0].text + updated)), title: headline(title, kept), source, updated: updated || kept.at(-1)!.at || Date.now(), messages: kept };
}

/** ChatGPT keeps a tree of every edit and retry: follow the branch that was on screen. */
function chatgpt(c: any): Imported | null {
  const messages: Turn[] = [], seen = new Set<string>();
  let id: string | undefined = c.current_node ?? Object.keys(c.mapping).at(-1);
  while (id && !seen.has(id)) {
    seen.add(id);
    const node: any = c.mapping[id], m = node?.message, role = m?.author?.role;
    if ((role === "user" || role === "assistant") && !m.metadata?.is_visually_hidden_from_conversation && /^(multimodal_)?text$/.test(m.content?.content_type))
      messages.push({ role, text: (m.content.parts ?? []).filter((p: unknown) => typeof p === "string").join("\n"), at: ms(m.create_time) });
    id = node?.parent;
  }
  return chat("ChatGPT", c.conversation_id ?? c.id, c.title, messages.reverse(), ms(c.update_time ?? c.create_time));
}

const claude = (c: any) => chat("Claude", c.uuid, c.name, (c.chat_messages ?? []).map((m: any): Turn =>
  ({ role: m.sender === "human" ? "user" : "assistant", text: words(m.content) || m.text || "", at: ms(m.created_at) })), ms(c.updated_at ?? c.created_at));

const plain = (html: string) => html.replace(/<(br|\/p|\/li|\/h\d|\/pre|\/tr)\s*\/?>/gi, "\n").replace(/<li[^>]*>/gi, "- ").replace(/<[^>]+>/g, "")
  .replace(/&(lt|gt|quot|#39|nbsp|amp);/g, (_, e) => ({ lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", amp: "&" } as Record<string, string>)[e]).replace(/\n{3,}/g, "\n\n").trim();

/** Google Takeout lists single prompts, not conversations: each day becomes one chat. */
function gemini(list: any[]): Imported[] {
  const days = new Map<string, Turn[]>();
  for (const a of [...list].sort((x, y) => ms(x.time) - ms(y.time))) {
    if (!/gemini|bard/i.test(a.header ?? "")) continue;
    const at = ms(a.time), day = new Date(at).toISOString().slice(0, 10);
    const asked = String(a.title ?? "").replace(/^Prompted\s+/, ""), said = plain((a.safeHtmlItem ?? []).map((h: any) => h.html ?? "").join("\n"));
    if (!said) continue;
    days.set(day, [...(days.get(day) ?? []), { role: "user", text: asked, at }, { role: "assistant", text: said, at }]);
  }
  return [...days].map(([day, turns]) => chat("Gemini", day, `Gemini, ${day}`, turns, turns.at(-1)!.at!)!).filter(Boolean);
}

/** Whatever one export file holds, worked out from its shape. */
export function fromExport(json: any): Imported[] {
  const list: any[] = Array.isArray(json) ? json : Array.isArray(json?.conversations) ? json.conversations : [json];
  if (list.some((a) => a?.header && a?.time)) return gemini(list);
  return list.map((c) => {
    if (c?.mapping) return chatgpt(c);
    if (c?.chat_messages) return claude(c);
    // the plain role/content shape many other tools write
    const turns = c?.messages ?? c?.chat?.messages;
    if (!Array.isArray(turns)) return null;
    return chat("Other", c.id, c.title ?? c.name, turns.filter((m: any) => m?.role === "user" || m?.role === "assistant")
      .map((m: any): Turn => ({ role: m.role, text: words(m.content ?? m.text), at: ms(m.timestamp ?? m.created_at) })), ms(c.updated_at ?? c.timestamp));
  }).filter((c): c is Imported => !!c);
}

const records = (text: string) => text.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

/** A session log. Tool calls, injected context and helper agents are left out. */
export function fromLog(source: "Claude Code" | "Codex", text: string): Imported | null {
  const messages: Turn[] = [];
  let session = "", cwd = "", title = "", updated = 0;
  const add = (role: string, body: string, at: number) => {
    // wrappers the tools add around what you typed
    if (!body || (role === "user" && /^\s*(<|Caveat:|# AGENTS\.md|\[Request interrupted)/.test(body))) return;
    updated = Math.max(updated, at);
    const last = messages.at(-1);
    if (last?.role === role && role === "assistant") last.text += "\n\n" + body;
    else messages.push({ role: role as Turn["role"], text: body, at });
  };
  for (const r of records(text)) {
    if (source === "Codex") {
      if (r.type === "session_meta") { session = r.payload?.id ?? ""; cwd = r.payload?.cwd ?? ""; if (r.payload?.source?.subagent) return null; }
      const p = r.payload;
      if (r.type === "response_item" && p?.type === "message" && (p.role === "user" || p.role === "assistant")) add(p.role, words(p.content), ms(r.timestamp));
    } else {
      if (r.type === "custom-title") title = r.customTitle;
      if ((r.type !== "user" && r.type !== "assistant") || r.isSidechain || r.isMeta || r.isCompactSummary) continue;
      session ||= r.sessionId ?? "";
      cwd ||= r.cwd ?? "";
      add(r.type, words(r.message?.content), ms(r.timestamp));
    }
  }
  const made = session ? chat(source, session, title, messages, updated) : null;
  return made && { ...made, cwd, session };
}

/** The conversation files inside a zip export. Read by parts, so a large archive with pictures is fine. */
export async function unzip(file: Blob, wanted: RegExp): Promise<{ name: string; text: string }[]> {
  const bytes = async (from: number, to: number) => new DataView(await file.slice(from, to).arrayBuffer());
  const tail = await bytes(Math.max(0, file.size - 66_000), file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("That is not a zip file.");
  const size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  if (start === 0xffffffff) throw new Error("That archive is too large. Unzip it and choose conversations.json.");
  const dir = await bytes(start, start + size), out: { name: string; text: string }[] = [], utf = new TextDecoder();
  for (let at = 0; at + 46 <= dir.byteLength && dir.getUint32(at, true) === 0x02014b50; ) {
    const method = dir.getUint16(at + 10, true), packed = dir.getUint32(at + 20, true), head = dir.getUint32(at + 42, true);
    const length = dir.getUint16(at + 28, true);
    const name = utf.decode(new Uint8Array(dir.buffer, at + 46, length));
    at += 46 + length + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
    if (!wanted.test(name)) continue;
    const local = await bytes(head, head + 30);
    const from = head + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const body = file.slice(from, from + packed);
    if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way Harnesser can't read. Unzip it first.`);
    out.push({ name, text: await (method ? new Response(body.stream().pipeThrough(new DecompressionStream("deflate-raw"))).text() : body.text()) });
  }
  return out;
}

export async function fromFile(file: File): Promise<Imported[]> {
  const wanted = /(^|\/)(conversations(-\d+)?|MyActivity|My Activity)\.json$/;
  const texts = /\.zip$/i.test(file.name) ? (await unzip(file, wanted)).map((f) => f.text) : [await file.text()];
  if (!texts.length) throw new Error("No conversations in that zip. For Gemini, ask Takeout for My Activity in JSON format.");
  const found = texts.flatMap((t) => {
    try { return fromExport(JSON.parse(t)); } catch { throw new Error("That file is not JSON Harnesser can read."); }
  });
  if (!found.length) throw new Error("No conversations were found in that file.");
  return found;
}
