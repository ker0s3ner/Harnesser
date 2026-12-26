// Memory is one Markdown file, shared with the terminal version: "- fact" lines under "## Topic" headings.
// A heading ending in " @<project id>" belongs to that project only.
export type Topic = { title: string; project: string; facts: string[] };

export const SECRET = /(sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY|(password|passwd|api[_-]?key|token|secret)\s*[:=]\s*\S+)/i;
const GENERAL = "General";

const find = (topics: Topic[], title: string, project: string) => {
  let t = topics.find((x) => x.project === project && x.title.toLowerCase() === title.toLowerCase());
  if (!t) topics.push((t = { title, project, facts: [] }));
  return t;
};

export function parse(text: string): Topic[] {
  const topics: Topic[] = [];
  let title = GENERAL, project = "";
  for (const line of text.split("\n")) {
    const head = /^##\s+(.*?)(?:\s+@(\w+))?\s*$/.exec(line);
    if (head) { title = head[1] || GENERAL; project = head[2] ?? ""; }
    else if (line.startsWith("- ") && line.slice(2).trim()) find(topics, title, project).facts.push(line.slice(2).trim());
  }
  return topics;
}

export const write = (topics: Topic[]) => topics.filter((t) => t.facts.length)
  .map((t) => `## ${t.title}${t.project ? ` @${t.project}` : ""}\n${t.facts.map((f) => `- ${f}`).join("\n")}\n`).join("\n");

/** A file in which another assistant keeps what it saved. */
export type Note = { source: string; path: string; text: string };

const stamp = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };

/** The notes that are new or changed since `seen`, packed into pieces small enough to show a model. Keys are never sent. */
export function unread(notes: Note[], seen: Record<string, string>, size = 5600): { text: string; marks: [string, string][] }[] {
  const batches: { text: string; marks: [string, string][] }[] = [];
  for (const n of notes) {
    const mark = stamp(n.text);
    if (seen[n.path] === mark) continue;
    const body = n.text.replace(/^---[\s\S]*?\n---/, "").split("\n").filter((l) => !SECRET.test(l)).join("\n").trim();
    const text = `### From ${n.source}\n${body}\n\n`.slice(0, size);
    let last = batches.at(-1);
    if (!last || last.text.length + text.length > size) batches.push((last = { text: "", marks: [] }));
    last.text += text;
    last.marks.push([n.path, mark]);
  }
  return batches;
}

export type Change = { topic?: string; add?: string[]; remove?: string[] };

/** Applies what a model proposed. Returns how many lines actually changed. */
export function apply(topics: Topic[], changes: Change[], project: string): number {
  let changed = 0;
  const same = (a: string, b: string) => a.toLowerCase().replace(/\W+/g, "") === b.toLowerCase().replace(/\W+/g, "");
  // a model working inside a project may only touch that project's topics and the shared ones
  const mine = () => topics.filter((t) => !t.project || t.project === project);
  for (const c of Array.isArray(changes) ? changes.slice(0, 20) : []) {
    for (const gone of c.remove ?? []) for (const t of mine()) {
      const at = t.facts.findIndex((f) => same(f, String(gone)));
      if (at >= 0) { t.facts.splice(at, 1); changed++; }
    }
    for (const raw of c.add ?? []) {
      const fact = String(raw).replace(/\s+/g, " ").replace(/^[-*•]\s*/, "").trim().slice(0, 400);
      if (fact.length < 4 || SECRET.test(fact) || mine().some((t) => t.facts.some((f) => same(f, fact)))) continue;
      const title = String(c.topic ?? "").replace(/[\n#@]/g, "").trim().slice(0, 60) || GENERAL;
      const at = mine().find((t) => t.title.toLowerCase() === title.toLowerCase()) ?? find(topics, title, project);
      at.facts.push(fact);
      changed++;
    }
  }
  return changed;
}
