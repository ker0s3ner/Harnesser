// The line above the message box: what the assistant is doing or why it stopped, what to do next,
// where the repository stands, and whoever is visiting (the fox, for Claude) acting it out.
import { pending } from "./approvals";
import { walkerFrames } from "./buddies";
import { FOX } from "./fox";
import { I } from "./icons";
import { esc } from "./md";
import { PLANS, PROVIDERS } from "./providers";
import { waiting } from "./queue";
import { Repo } from "./repo";
import { Chat } from "./state";
import { lasted } from "./turns";
import { exhausted, until, windows } from "./usage";
import { working } from "./worklog";
import "./strip.css";

export type Act = "stop" | "continue" | "retry" | "model" | "review" | "commit" | "answer" | "build";
export type Mood = "ready" | "listening" | "asleep" | "working" | "thinking" | "asking" | "done" | "stopped" | "error" | "spent";
type Now = { mood: Mood; text: string; acts: [Act, string][] };
type Run = { since: number; phase?: string } | undefined;

const NAP = 3 * 60_000; // quiet this long and the fox curls up

const ago = (at: number) => {
  const m = Math.floor((Date.now() - at) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};

/** Every way a chat can stand, most pressing first. */
export function standing(chat: Chat, run: Run, typed: boolean): Now {
  const who = PROVIDERS[chat.provider]?.label ?? chat.provider;
  const ask = pending(chat.id);
  if (ask) return { mood: "asking", text: `${who} needs your OK`, acts: [["answer", "Show"], ["stop", "Stop"]] };
  if (run) {
    const phase = run.phase ?? "Working";
    return { mood: phase === "Thinking" ? "thinking" : "working", text: `${phase}… ${working(run.since)}`, acts: [["stop", "Stop"]] };
  }
  const held = waiting.get(chat.id), out = exhausted(chat.provider);
  if (held) {
    const at = Math.max(0, ...windows(held).filter((w) => w.used >= 0.999).map((w) => w.resets));
    return { mood: "spent", text: `Waiting for ${PROVIDERS[held].label} to reset${at ? `, in ${until(at)}` : ""}`, acts: [["model", "Switch model"]] };
  }
  if (out) return { mood: "spent", text: `${who}: ${out.charAt(0).toLowerCase()}${out.slice(1)}`, acts: [["model", "Switch model"]] };
  // memory notes and the like are not how the work ended
  const last = [...chat.messages].reverse().find((m) => !(m.role === "note" && /^(Memory updated|Queued to try)/.test(m.text)));
  const left = chat.todos?.filter((t) => t.status !== "completed").length ?? 0;
  const quiet = Date.now() - chat.updated > NAP;
  if (typed) return { mood: "listening", text: "Listening", acts: [] };
  if (!last) return { mood: "ready", text: "Ready when you are", acts: [] };
  if (last.role === "note" && last.text === "stopped") return { mood: "stopped", text: `You stopped it ${ago(chat.updated)}`, acts: [["continue", "Continue"], ["retry", "Start over"]] };
  if (last.role === "error") return { mood: "error", text: `Stopped with an error ${ago(chat.updated)}`, acts: [["retry", "Retry"], ["model", "Switch model"]] };
  if (last.role === "user" || last.role === "tool" || last.role === "thought") return { mood: "stopped", text: "It was cut off before finishing", acts: [["continue", "Continue"]] };
  if (left) return { mood: "stopped", text: `Stopped with ${left} task${left > 1 ? "s" : ""} left`, acts: [["continue", "Continue"]] };
  if (chat.plan && PLANS.has(chat.provider) && last.role === "assistant") return { mood: "asking", text: "Plan ready", acts: [["build", "Build it"]] };
  const took = [...chat.messages].reverse().find((m) => m.role === "user")?.took;
  const changed = [...chat.messages].reverse().find((m) => m.role === "user")?.changes?.length;
  return { mood: quiet ? "asleep" : "done", text: `Done${took ? ` in ${lasted(took)}` : ""} · ${ago(chat.updated)}`, acts: changed ? [["review", "Review"], ["commit", "Commit"]] : [] };
}

const POSE: Record<Mood, "stand" | "sit" | "sleep"> = {
  ready: "sit", listening: "stand", asleep: "sleep", working: "stand", thinking: "sit",
  asking: "sit", done: "sit", stopped: "sit", error: "sit", spent: "sleep",
};
const SAYS: Partial<Record<Mood, string>> = { asking: "!", stopped: "?", error: "…", thinking: "…", asleep: "z z", spent: "z z" };

export function strip(on: (act: Act | "branch" | "changes", anchor: Element) => void) {
  const el = document.createElement("div");
  el.className = "strip";
  el.innerHTML = `<div class="now" role="status"><i></i><span></span></div>
    <div class="den" aria-hidden="true"><div class="pet"><b></b><div class="skin"></div></div></div>
    <div class="acts"></div><button class="pill repo" data-s="branch" hidden></button><button class="pill diff" data-s="changes" hidden></button>`;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const den = q(".den"), pet = q(".pet"), skin = q(".skin");
  let who = "", was = "", drawn = "", timer = 0;

  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-s]");
    if (b) on(b.dataset.s as Act, b);
  });
  // a click on the fox and it leaps
  den.addEventListener("click", () => { pet.classList.remove("leap"); void pet.offsetWidth; pet.classList.add("leap"); });
  pet.addEventListener("animationend", (e) => { if (e.animationName === "pet-leap") pet.classList.remove("leap"); });

  function draw(chat: Chat, run: Run, typed: boolean, repo: Repo | null) {
    clearTimeout(timer);
    const now = standing(chat, run, typed);
    if (who !== chat.provider) {
      who = chat.provider;
      el.dataset.who = who;
      skin.innerHTML = who === "claude" ? FOX : `<div class="walk">${walkerFrames(who)}</div>`;
    }
    el.dataset.mood = now.mood;
    skin.dataset.pose = POSE[now.mood];
    q(".pet b").textContent = SAYS[now.mood] ?? "";
    q(".now span").textContent = now.text;
    q(".now").title = now.text;
    // a reply that has just ended well is worth a jump
    if (now.mood === "done" && (was === "working" || was === "thinking")) pet.classList.add("leap");
    was = now.mood;
    const html = now.acts.map(([a, label], i) => `<button class="pill${i ? "" : " main"}" data-s="${a}">${a === "stop" ? I.stop : ""}${esc(label)}</button>`).join("");
    if (html !== drawn) q(".acts").innerHTML = drawn = html;
    const branch = q(".repo"), diff = q(".diff");
    branch.hidden = chat.kind !== "code" || !repo?.branch;
    diff.hidden = chat.kind !== "code" || !repo?.files;
    if (repo) {
      branch.innerHTML = `${I.branch}<span>${esc(repo.branch)}</span>${repo.ahead ? `<em>↑${repo.ahead}</em>` : ""}${repo.behind ? `<em>↓${repo.behind}</em>` : ""}`;
      branch.title = `${repo.branch}${repo.worktree ? " (worktree)" : ""} — switch, branch off, commit, push`;
      diff.innerHTML = `<span>${repo.files} file${repo.files > 1 ? "s" : ""}</span><em class="up">+${repo.add}</em><em class="dn">−${repo.del}</em>`;
      diff.title = "Review uncommitted changes";
    }
    // nodding off needs no event to happen
    if (now.mood === "done") timer = window.setTimeout(() => draw(chat, run, typed, repo), Math.max(1000, chat.updated + NAP - Date.now()));
  }
  return { el, draw, stop: () => clearTimeout(timer) };
}
