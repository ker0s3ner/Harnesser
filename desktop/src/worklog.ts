// What a reply did, one row per step: an icon, a few words, and the whole call and its output a click away.
// The layout follows T3 Code's work log (github.com/pingdotgg/t3code, MIT).
import { diffRows } from "./diff";
import { I } from "./icons";
import { esc, render } from "./md";
import type { Msg } from "./state";
import { lasted } from "./turns";

type Kind = [match: RegExp, icon: string, done: string, doing: string];
// first match wins, so the narrow names come before the broad ones
const KINDS: Kind[] = [
  [/^(web_?search|google_web_search)/i, I.globe, "Searched the web for", "Searching the web for"],
  [/fetch|^browser_(open|read)|open_url/i, I.globe, "Opened", "Opening"],
  [/^browser_/i, I.globe, "Used the page", "Using the page"],
  [/bash|shell|command|exec|terminal/i, I.terminal, "Ran", "Running"],
  [/edit|write|patch|replace|file_?change|create/i, I.edit, "Edited", "Editing"],
  [/read|view|cat$/i, I.file, "Read", "Reading"],
  [/grep|search|glob|find/i, I.search, "Searched for", "Searching for"],
  [/list|^ls$/i, I.folder, "Listed", "Listing"],
  [/task|agent|delegate/i, I.tasks, "Delegated", "Delegating"],
];

/** "Bash: npm test" as a sentence: what was done, and to what. */
export function describe(text: string, running: boolean): { icon: string; verb: string; target: string } {
  const at = text.indexOf(": "), name = at < 0 ? text : text.slice(0, at), target = at < 0 ? "" : text.slice(at + 2);
  if (name === "note") return { icon: I.note, verb: target, target: "" };
  const kind = KINDS.find(([re]) => re.test(name));
  if (!kind) return { icon: I.prefs, verb: name.replace(/^mcp__/, "").replace(/__|_/g, " "), target };
  return { icon: kind[1], verb: running ? kind[3] : kind[2], target };
}

const block = (label: string, body: string) => `<div class="io"><small>${label}</small><pre>${esc(body)}</pre></div>`;

/** `key` says which row this is, so it stays open while the reply is redrawn around it. */
export function row(m: Msg, key: string, open: boolean, live: boolean): string {
  if (m.role === "thought") {
    const first = m.text.trim().split("\n").pop()!.replace(/[*_`#]/g, "").slice(0, 120);
    return `<details class="step thought${live ? " running" : ""}" data-k="${key}"${open ? " open" : ""}><summary><i>${I.memory}</i><span><b>${live ? "Thinking" : "Thought"}</b> <em>${esc(first)}</em></span></summary>
      ${open ? `<div class="reasoning">${render(m.text)}</div>` : ""}</details>`;
  }
  const running = live && !!m.call && !m.done;
  const { icon, verb, target } = describe(m.text, running);
  const head = `<i>${icon}</i><span><b>${esc(verb)}</b> ${target ? `<code>${esc(target)}</code>` : ""}</span>${m.failed ? `<em class="failed" title="Failed">${I.close}</em>` : ""}`;
  const cls = `step${running ? " running" : ""}${m.failed ? " bad" : ""}`;
  if (!m.detail && !m.output) return `<div class="${cls}"><p>${head}</p></div>`;
  const body = !open ? "" : `${m.detail ? (m.diff ? diffRows(m.detail) : block("Input", m.detail)) : ""}${m.output ? block(m.failed ? "Error" : "Output", m.output) : ""}`;
  return `<details class="${cls}" data-k="${key}"${open ? " open" : ""}><summary>${head}</summary>${body}</details>`;
}

const SHOWN = 4;

/** A run of steps. While it grows, only the newest few are on show. */
export function group(steps: [Msg, number][], opened: Set<string>, live: boolean): string {
  const all = `g${steps[0][1]}`, hidden = live && !opened.has(all) ? Math.max(0, steps.length - SHOWN) : 0;
  return (hidden ? `<button class="earlier" data-k="${all}">+${hidden} earlier step${hidden === 1 ? "" : "s"}</button>` : "") +
    steps.slice(hidden).map(([m, n]) => row(m, `s${n}`, opened.has(`s${n}`), live && n === steps[steps.length - 1][1] && m.role === "thought" || live && m.role === "tool")).join("");
}

export const working = (since: number) => lasted(Math.max(0, Date.now() - since));
