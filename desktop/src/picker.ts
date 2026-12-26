// The model menu: assistants down the side, their models in the middle, the chosen one's thinking level on the right.
import { I } from "./icons";
import { buddy } from "./buddies";
import { dialog } from "./menu";
import { esc } from "./md";
import { CLAUDE_MODELS, EFFORTS, Model, PROVIDERS, PLANS } from "./providers";
import { Chat, env, installed, save, state, ui, usable } from "./state";
import { exhausted, refreshUsage } from "./usage";

const known: Record<string, Model> = {};
// Some tools take many seconds to list their models, so the last answer is shown until the new one arrives.
const KEY = "harnesser.models";
const lists: Record<string, Model[]> = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? "") || {}; } catch { return {}; } })();
const learn = (p: string, models: Model[]) => { for (const m of models) known[`${p}/${m[0]}`] = m; };
for (const [p, models] of Object.entries(lists)) learn(p, models);
learn("claude", CLAUDE_MODELS); // known without asking anyone

const waiting = new Set<string>();
const watchers = new Set<() => void>();
let catalog: Promise<void> | null = null;
/** Asks every assistant for its models, once. */
export const loadCatalog = () => (catalog ??= Promise.all(installed().map(async (p) => {
  waiting.add(p.key);
  const models = await p.models(state.settings).catch(() => [] as Model[]);
  // a tool that failed answers with nothing but its default: keep the list from last time
  const failed = !p.local && models.every(([id]) => !id) && lists[p.key]?.some(([id]) => id);
  if (!failed) { lists[p.key] = models; learn(p.key, models); localStorage.setItem(KEY, JSON.stringify(lists)); }
  waiting.delete(p.key);
  watchers.forEach((f) => f());
})).then(() => {}));
// an agent reached over ACP only says which models it has once it has run
addEventListener("models", (e) => {
  const key = (e as CustomEvent<string>).detail;
  void PROVIDERS[key]?.models(state.settings).then((models) => {
    lists[key] = models; learn(key, models); localStorage.setItem(KEY, JSON.stringify(lists));
    watchers.forEach((f) => f());
  });
});
/** What is known right now, without waiting for anyone. */
export const catalogNow = () => installed().map((p) => [p.key, lists[p.key] ?? (p.local ? [] : [["", "Default", []]])] as [string, Model[]]);

export const modelName = (p: string, m: string) => known[`${p}/${m}`]?.[1] ?? (m || PROVIDERS[p]?.label || p);
/** The name under a reply: the model's own, with "Claude" in front of Claude's short ones. */
export const fullName = (p: string, m: string) => (p === "claude" && m ? `Claude ${modelName(p, m)}` : modelName(p, m));
/** The effort levels a model accepts; none for tools that ignore effort. */
export const effortsFor = (p: string, m: string): string[] =>
  known[`${p}/${m}`]?.[2] ?? (["claude", "codex", "opencode"].includes(p) ? EFFORTS : []);
/** Models a subscription doesn't cover. Ones that have refused for lack of credits are remembered too. */
export const needsCredits = (p: string, m: string) =>
  (p === "claude" && m.includes("fable")) || (p === "opencode" && m.startsWith("opencode/") && !/-free$|big-pickle$/.test(m)) || state.settings.paid.includes(`${p}/${m}`);
export const cap = (e: string) => (e === "xhigh" ? "XHigh" : e ? e[0].toUpperCase() + e.slice(1) : "Default");

/** Models with a quicker, costlier tier that the tool can be asked for. */
export const hasFast = (p: string) => p === "codex";

export async function modelPicker(chat: Chat, anchor: Element | null, done: () => void) {
  const d = dialog(`<nav></nav><div class="middle"><label>${I.search}<input placeholder="Search models..." spellcheck="false"></label><div class="list"><p class="none">Looking for models…</p></div></div>
    <aside></aside><footer></footer>`, "picker");
  const input = d.el.querySelector("input")!, list = d.el.querySelector<HTMLElement>(".list")!;
  const rail = d.el.querySelector<HTMLElement>("nav")!, side = d.el.querySelector<HTMLElement>("aside")!, foot = d.el.querySelector<HTMLElement>("footer")!;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    d.el.parentElement!.classList.add("anchored");
    d.el.style.right = Math.max(10, Math.min(innerWidth - 590, innerWidth - r.right - 20)) + "px";
    // open upwards from the composer, downwards when there is more room below
    if (r.top > innerHeight / 2) d.el.style.bottom = innerHeight - r.top + 8 + "px"; else d.el.style.top = r.bottom + 8 + "px";
    d.el.style.maxHeight = Math.max(r.top, innerHeight - r.bottom) - 24 + "px";
  }
  input.focus();
  void loadCatalog();
  const enabled = new Set(usable().map((p) => p.key));
  // Antigravity runs Google's Gemini models, so it stands in for the Gemini CLI's bare "Default"
  if (enabled.has("antigravity")) enabled.delete("gemini");
  const groups = () => catalogNow().filter(([p]) => enabled.has(p));
  const title = (p: string) => (p === "antigravity" || p === "gemini" ? "Gemini" : PROVIDERS[p].label);
  const starred = () => new Set(state.settings.favorites);
  let shownFrom = enabled.has(chat.provider) ? chat.provider : groups()[0]?.[0] ?? "";
  let index = 0, everything = false;
  const opts = () => Array.from(list.querySelectorAll<HTMLElement>(".opt:not(.off)"));
  const mark = () => opts().forEach((o, i) => { o.classList.toggle("sel", i === index); if (i === index) o.scrollIntoView({ block: "nearest" }); });
  const row = (p: string, m: string, text: string, key: number) => {
    const current = p === chat.provider && m === chat.model, out = exhausted(p), paid = needsCredits(p, m), star = starred().has(`${p}/${m}`);
    return `<div class="opt ${current ? "current" : ""} ${out ? "off" : ""} ${paid ? "paid" : ""}" data-p="${p}" data-m="${esc(m)}" title="${esc(out || (paid ? "Not part of a subscription: needs paid credits or an API key" : ""))}">${buddy(p)}<span>${esc(text)}${current ? ' <b class="tick">✓</b>' : ""}</span>` +
      `${paid ? '<i class="token">Credits</i>' : ""}<button class="star ${star ? "on" : ""}" title="${star ? "Remove from" : "Add to"} favourites">${I.star}</button>${key < 9 && !out ? `<kbd>${env.os === "macos" ? "⌘" : "^"}${key + 1}</kbd>` : ""}</div>`;
  };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean), fav = starred();
    const matches = (p: string, text: string) => words.every((w) => `${title(p)} ${PROVIDERS[p].label} ${text}`.toLowerCase().includes(w));
    // searching looks everywhere; otherwise one assistant, or the favourites
    const rows = groups().filter(([p]) => words.length || shownFrom === "*" || p === shownFrom)
      .flatMap(([p, models]) => models.filter(([m, text]) => matches(p, text) && (words.length || shownFrom !== "*" || fav.has(`${p}/${m}`))).map(([m, text]) => [p, m, text] as const));
    const cut = !everything && !words.length && rows.length > 8 ? 6 : rows.length;
    const out = !words.length && shownFrom !== "*" ? exhausted(shownFrom) : "";
    list.innerHTML = (out ? `<p class="none">${esc(out)}</p>` : "") + rows.slice(0, cut).map(([p, m, text], i) => row(p, m, text, i)).join("") +
      (cut < rows.length ? '<button class="more">Show more</button>' : "") ||
      `<p class="none">${waiting.has(shownFrom) || (waiting.size && (words.length || shownFrom === "*")) ? "Looking for models…" : shownFrom === "*" && !words.length ? "No favourites yet. Star a model to keep it here." : "No matches"}</p>`;
    rail.innerHTML = `<button data-rail="*" class="${shownFrom === "*" ? "on" : ""}" title="Favourites">${I.star}</button>` +
      groups().map(([p]) => `<button data-rail="${p}" class="${shownFrom === p ? "on" : ""} ${exhausted(p) ? "spent" : ""}" title="${esc(title(p))}${p === "antigravity" ? " (via Antigravity)" : PROVIDERS[p].local ? " (on this computer)" : ""}">${buddy(p)}</button>`).join("") +
      `<span></span><button data-add title="Assistants">${I.plus}</button>`;
    const levels = effortsFor(chat.provider, chat.model);
    side.hidden = !levels.length;
    side.innerHTML = `<header>Reasoning<small>${esc(modelName(chat.provider, chat.model))}</small></header>` +
      ["", ...levels].map((e) => `<button data-effort="${e}" class="${chat.effort === e ? "on" : ""}">${cap(e)}${chat.effort === e ? "<b>✓</b>" : ""}</button>`).join("");
    const speed = hasFast(chat.provider) ? `<div class="seg"><button data-fast="" class="${state.settings.fast ? "" : "on"}">Standard</button><button data-fast="1" class="${state.settings.fast ? "on" : ""}" title="Faster replies, using more of your plan">⚡ Fast</button></div>` : "";
    const planning = !!chat.plan && PLANS.has(chat.provider), full = !planning && state.settings.yolo;
    const access = chat.kind === "code" ? `<button data-access class="${full ? "full" : ""}" title="${planning ? "Reads and proposes, changes nothing. Click to let it work." : full ? "Runs commands and edits without asking" : "May edit files in this folder only"}">${I.shield}${planning ? "Plan first" : full ? "Full access" : "Ask first"}</button>` : "";
    foot.hidden = !speed && !access;
    foot.innerHTML = `${speed}<span></span>${access}`;
    index = Math.max(0, opts().findIndex((o) => o.classList.contains("current")));
    mark();
  };
  const choose = (o?: HTMLElement | null, stay = false) => {
    if (!o || o.classList.contains("off")) return;
    const p = o.dataset.p!, m = o.dataset.m!;
    if (p !== chat.provider || m !== chat.model) delete chat.sessions[p];
    chat.provider = p;
    chat.model = m;
    if (chat.effort && !effortsFor(p, m).includes(chat.effort)) chat.effort = "";
    save(); done();
    // clicked models with levels keep the menu open, so the level is one more click
    if (stay && effortsFor(p, m).length) draw(); else d.close();
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); index = Math.max(0, Math.min(opts().length - 1, index + (e.key === "ArrowDown" ? 1 : -1))); mark(); }
    if (e.key === "Enter") choose(opts()[index]);
    if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); choose(list.querySelectorAll<HTMLElement>(".opt")[+e.key - 1]); }
  });
  d.el.addEventListener("click", (e) => {
    const t = e.target as HTMLElement, b = t.closest<HTMLElement>("button");
    if (b?.classList.contains("star")) {
      const o = b.closest<HTMLElement>(".opt")!, id = `${o.dataset.p}/${o.dataset.m}`, now = starred();
      now.has(id) ? now.delete(id) : now.add(id);
      state.settings.favorites = [...now];
      save(); return draw();
    }
    if (!b) return choose(t.closest<HTMLElement>(".opt"), true);
    if (b.dataset.rail) { shownFrom = b.dataset.rail; everything = false; input.value = ""; draw(); return input.focus(); }
    if ("add" in b.dataset) { d.close(); return ui.prefs("providers"); }
    if (b.classList.contains("more")) { everything = true; return draw(); }
    if (b.dataset.effort !== undefined) { chat.effort = b.dataset.effort; save(); d.close(); return done(); }
    if (b.dataset.fast !== undefined) { state.settings.fast = !!b.dataset.fast; save(); done(); return draw(); }
    if ("access" in b.dataset) { if (chat.plan && PLANS.has(chat.provider)) chat.plan = false; else state.settings.yolo = !state.settings.yolo; save(); done(); draw(); }
  });
  draw();
  // later answers are drawn in without moving the keyboard selection
  const update = () => {
    if (!d.el.isConnected) return void watchers.delete(update);
    const at = opts()[index], id = at && `${at.dataset.p}/${at.dataset.m}`;
    draw();
    const again = opts().findIndex((o) => `${o.dataset.p}/${o.dataset.m}` === id);
    if (again >= 0) { index = again; mark(); }
  };
  for (const f of watchers) f(); // drops menus that have closed
  watchers.add(update);
  void refreshUsage().then(update);
}
