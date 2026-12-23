// One reply is one message, however many tools ran inside it.
import type { Msg } from "./state";

/** Runs of everything between two of the user's messages: [first, last] indexes. */
export function replies(messages: Msg[]): [number, number][] {
  const found: [number, number][] = [];
  messages.forEach((m, i) => {
    if (m.role === "user" || m.role === "shell") return;
    const last = found[found.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else found.push([i, i]);
  });
  return found;
}

/** "Ran 2 commands, changed 1 file, and performed 1 other action" */
export function summary(tools: string[], changed = 0): string {
  const name = (t: string) => t.split(":")[0];
  const commands = tools.filter((t) => /bash|shell|command|exec/i.test(name(t))).length;
  const edits = tools.filter((t) => /edit|write|patch|file_?change|replace/i.test(name(t)) && !/todo/i.test(name(t)));
  const files = changed || new Set(edits).size;
  const other = tools.length - commands - edits.length;
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  const parts = [commands && `ran ${n(commands, "command")}`, files && `changed ${n(files, "file")}`,
    other && `performed ${other}${commands || files ? " other" : ""} action${other === 1 ? "" : "s"}`].filter(Boolean) as string[];
  const text = parts.length > 2 ? `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}` : parts.join(" and ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

export function lasted(ms: number): string {
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)}s` : s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
}
