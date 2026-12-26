// Finding what was attached to a message: @models and @files, $skills and a leading /command.
export type Mentionable = { name: string; provider: string; model: string; efforts?: string[] };
export type Mark = { at: number; end: number; kind: "model" | "file" | "skill" | "command"; name: string; model?: Mentionable };
export type Known = { models: Mentionable[]; skills: Iterable<string>; commands: Iterable<string> };

export function marks(text: string, known: Known): Mark[] {
  const out: Mark[] = [];
  const skills = new Set(known.skills), commands = new Set(known.commands);
  const models = [...known.models].sort((a, b) => b.name.length - a.name.length);
  const command = /^\/([\w:-]+)(?=\s|$)/.exec(text);
  if (command && commands.has(command[1])) out.push({ at: 0, end: command[0].length, kind: "command", name: command[1] });
  for (const m of text.matchAll(/(?<=^|[\s(])[@$]/g)) {
    const at = m.index!, rest = text.slice(at + 1);
    if (out.some((o) => at < o.end && at >= o.at)) continue;
    if (m[0] === "$") {
      const name = /^[\w:-]+/.exec(rest)?.[0];
      if (name && skills.has(name)) out.push({ at, end: at + 1 + name.length, kind: "skill", name });
      continue;
    }
    const model = models.find((x) => rest.toLowerCase().startsWith(x.name.toLowerCase()) && !/^[\w-]|^\.\w/.test(rest.slice(x.name.length)));
    if (model) { out.push({ at, end: at + 1 + model.name.length, kind: "model", name: model.name, model }); continue; }
    // a path: has a folder or an extension, and no trailing punctuation
    const path = /^[^\s@]*[\w/]/.exec(rest)?.[0];
    if (path && /[./]/.test(path)) out.push({ at, end: at + 1 + path.length, kind: "file", name: path });
  }
  return out.sort((a, b) => a.at - b.at);
}

const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** How to run a mentioned model on one task from a shell. */
export function runLine(m: Mentionable): string {
  const id = quoted(m.model);
  switch (m.provider) {
    case "claude": return `claude -p --model ${id} --permission-mode acceptEdits "<task>"`;
    case "codex": return `codex exec --skip-git-repo-check -m ${id} "<task>"`;
    case "gemini": return `gemini -m ${id} --approval-mode auto_edit -p "<task>"`;
    case "antigravity": return `agy --model ${quoted(m.efforts?.length ? `${m.model}-${m.efforts.includes("medium") ? "medium" : m.efforts[0]}` : m.model)} --mode accept-edits --prompt="<task>"`;
    case "opencode": return `opencode run -m ${id} "<task>"`;
    case "qwen": return `qwen -m ${id} --approval-mode auto-edit "<task>"`;
    case "lmstudio": return `lms chat ${id} -p "<task>"`;
    case "ollama": return `ollama run ${id} "<task>"`;
    case "aider": return `aider --yes-always --model ${id} --message "<task>"`;
    default: return `# ${m.provider} cannot be run for one task from a shell`;
  }
}

export function delegation(found: Mark[], provider: string, model: string): string {
  const others = [...new Map(found.flatMap((f) => (f.model && !(f.model.provider === provider && f.model.model === model) ? [[f.name, f.model] as const] : []))).values()];
  if (!others.length) return "";
  return `\n\n[The user attached other models to this message. To have one do part of the work, run it from your shell in the project folder:\n${others.map((m) => `- ${m.name}: ${runLine(m)}`).join("\n")}\nIt cannot see this conversation, so give it a complete task, and check what it did before you report it.]`;
}
