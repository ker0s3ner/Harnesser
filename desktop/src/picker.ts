// The model menu: one row per model, an effort slider under the selected one.
import { buddy } from "./buddies";
import { dialog } from "./menu";
import { esc } from "./md";
import { EFFORTS, Model, PROVIDERS } from "./providers";
import { Chat, installed, save, state, ui, usable } from "./state";
import { exhausted, refreshUsage } from "./usage";

let catalog: Promise<[string, Model[]][]> | null = null;
const known: Record<string, Model> = {};
export const loadCatalog = () => (catalog ??= Promise.all(installed().map(async (p) => {
  const models = await p.models(state.settings).catch(() => [] as Model[]);
  for (const m of models) known[`${p.key}/${m[0]}`] = m;
  return [p.key, models] as [string, Model[]];
})));

export const modelName = (p: string, m: string) => known[`${p}/${m}`]?.[1] ?? (m || PROVIDERS[p]?.label || p);
/** The effort levels a model accepts; none for tools that ignore effort. */
export const effortsFor = (p: string, m: string): string[] =>
  known[`${p}/${m}`]?.[2] ?? (["claude", "codex", "opencode"].includes(p) ? EFFORTS : []);
export const cap = (e: string) => (e === "xhigh" ? "XHigh" : e ? e[0].toUpperCase() + e.slice(1) : "Default");

export async function modelPicker(chat: Chat, anchor: Element | null, done: () => void) {
  const d = dialog(`<input placeholder="Search models" spellcheck="false"><div class="list"><p class="none">Looking for models…</p></div>`, "picker");
  const input = d.el.querySelector("input")!, list = d.el.querySelector<HTMLElement>(".list")!;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    d.el.parentElement!.classList.add("anchored");
    d.el.style.right = Math.max(10, innerWidth - r.right - 40) + "px";
    // open upwards from the composer, downwards when there is more room below
    if (r.top > innerHeight / 2) d.el.style.bottom = innerHeight - r.top + 8 + "px"; else d.el.style.top = r.bottom + 8 + "px";
    d.el.style.maxHeight = Math.max(r.top, innerHeight - r.bottom) - 24 + "px";
  }
  input.focus();
  const [all] = await Promise.all([loadCatalog(), refreshUsage()]);
  if (!d.el.isConnected) return;
  const enabled = new Set(usable().map((p) => p.key));
  // Antigravity runs Google's Gemini models, so it stands in for the Gemini CLI's bare "Default"
  if (enabled.has("antigravity")) enabled.delete("gemini");
  const groups = all.filter(([p]) => enabled.has(p));
  const title = (p: string) => (p === "antigravity" || p === "gemini" ? "Gemini" : PROVIDERS[p].label);
  const note = (p: string) => (p === "antigravity" ? "via Antigravity" : PROVIDERS[p].local ? "on this computer" : "");
  let index = 0;
  const opts = () => Array.from(list.querySelectorAll<HTMLElement>(".opt:not(.off)"));
  const mark = () => opts().forEach((o, i) => { o.classList.toggle("sel", i === index); if (i === index) o.scrollIntoView({ block: "nearest" }); });
  const slider = () => {
    const steps = effortsFor(chat.provider, chat.model);
    if (steps.length < 2) return "";
    const at = chat.effort && steps.includes(chat.effort) ? steps.indexOf(chat.effort) : Math.floor((steps.length - 1) / 2);
    return `<div class="effortbar"><input type="range" min="0" max="${steps.length - 1}" step="1" value="${at}" aria-label="Effort"></div>`;
  };
  const row = (p: string, m: string, text: string) => {
    const current = p === chat.provider && m === chat.model, out = exhausted(p);
    return `<div class="opt ${current ? "current" : ""} ${out ? "off" : ""}" data-p="${p}" data-m="${esc(m)}">${buddy(p)}<span>${esc(text)}</span>` +
      `${current && effortsFor(p, m).length ? `<em>${cap(chat.effort)}</em>` : ""}${current ? '<b class="tick">✓</b>' : ""}</div>` + (current && !out ? slider() : "");
  };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/);
    let html = "";
    for (const [p, models] of groups) {
      const shown = models.filter(([, text]) => words.every((w) => `${title(p)} ${PROVIDERS[p].label} ${text}`.toLowerCase().includes(w)));
      if (!shown.length) continue;
      const out = exhausted(p);
      html += `<section class="${out ? "spent" : ""}"><h4>${esc(title(p))}<small>${esc(out || note(p))}</small></h4>${shown.map(([m, text]) => row(p, m, text)).join("")}</section>`;
    }
    list.innerHTML = html || '<p class="none">No matches</p>';
    index = Math.max(0, opts().findIndex((o) => o.classList.contains("current")));
    mark();
  };
  const choose = (o?: HTMLElement | null) => {
    if (!o || o.classList.contains("off")) return;
    const p = o.dataset.p!, m = o.dataset.m!;
    if (p !== chat.provider || m !== chat.model) delete chat.sessions[p];
    chat.provider = p;
    chat.model = m;
    if (chat.effort && !effortsFor(p, m).includes(chat.effort)) chat.effort = "";
    save(); d.close(); done();
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); index = Math.max(0, Math.min(opts().length - 1, index + (e.key === "ArrowDown" ? 1 : -1))); mark(); }
    if (e.key === "Enter") choose(opts()[index]);
  });
  list.addEventListener("input", (e) => {
    const range = e.target as HTMLInputElement;
    chat.effort = effortsFor(chat.provider, chat.model)[+range.value];
    list.querySelector(".opt.current em")!.textContent = cap(chat.effort);
    save(); done(); ui.refresh();
  });
  list.addEventListener("click", (e) => choose((e.target as HTMLElement).closest<HTMLElement>(".opt")));
  draw();
}
