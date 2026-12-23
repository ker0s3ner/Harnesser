// The letter and the snowman: news from the project, with any resets you have waiting.
import bundled from "../../docs/news.json";
import { invoke } from "./api";
import { asset } from "./asset";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { season } from "./season";
import { env, save, state, ui } from "./state";
import { spend } from "./usageview";
import { refreshUsage, resets } from "./usage";

type Letter = { id: string; title: string; body: string; from?: string; until?: string; link?: { label: string; url: string } };
let letters: Letter[] = bundled;

const today = () => new Date().toLocaleDateString("en-CA"); // 2026-12-31
/** Those in date, newest first. */
const current = () => letters.filter((l) => (!l.from || l.from <= today()) && (!l.until || today() <= l.until))
  .sort((a, b) => (b.from ?? "").localeCompare(a.from ?? ""));
const unread = () => current().filter((l) => !state.settings.readNews.includes(l.id));

function mark() {
  const n = unread().length;
  const button = document.querySelector<HTMLElement>("#letters");
  if (button) {
    button.hidden = !current().length;
    button.querySelector("b")!.textContent = n ? String(n) : "";
  }
  document.body.classList.toggle("has-mail", n > 0);
}

export function openLetters() {
  const list = current(), fresh = new Set(unread().map((l) => l.id));
  const d = dialog(`<header><h2>Letters</h2><button class="icon" data-close title="Close">${I.close}</button></header><div class="letters"></div>`, "sheet-dialog");
  const draw = () => {
    d.el.querySelector(".letters")!.innerHTML = (resets.count
      ? `<article class="gift"><h3>You have ${resets.count} saved Codex reset${resets.count > 1 ? "s" : ""}</h3><button class="primary" data-use>Use one</button></article>` : "") +
      (list.map((l) => `<article><img src="${asset("gift/letter.svg")}" alt=""><h3>${esc(l.title)}${fresh.has(l.id) ? " <em>new</em>" : ""}</h3><p>${esc(l.body)}</p>
        ${l.link && /^https:\/\//.test(l.link.url) ? `<button data-url="${esc(l.link.url)}">${esc(l.link.label)}</button>` : ""}</article>`).join("") || '<p class="none">No letters right now.</p>');
  };
  draw();
  d.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("close" in b.dataset) d.close();
    if (b.dataset.url) { d.close(); ui.browser(b.dataset.url); }
    if ("use" in b.dataset) void spend(resets.list[0]?.id ?? null).then(draw);
  });
  state.settings.readNews = [...new Set([...state.settings.readNews, ...list.map((l) => l.id)])].slice(-40);
  save();
  mark();
}

export async function setupGifts() {
  document.querySelector("#letters")!.addEventListener("click", openLetters);
  // the snowman and envelope on an empty chat
  addEventListener("click", (e) => { if ((e.target as HTMLElement).closest(".gifts button")) openLetters(); });
  mark();
  const fetched = await invoke<string>("news").catch(() => "");
  try {
    const found = JSON.parse(fetched) as Letter[];
    // what came with the app stays unless the website has a letter of the same name
    if (Array.isArray(found)) letters = [...found.filter((l) => l?.id && l.title && l.body), ...bundled.filter((b) => !found.some((l) => l.id === b.id))];
  } catch { /* offline: the bundled letters will do */ }
  if (env.bins.includes("codex")) await refreshUsage();
  mark();
}

/** What an empty chat shows under its greeting. */
export const giftsHtml = () =>
  `<div class="gifts">${season() === "winter" ? `<button class="snowman" title="A snowman with something for you"><img src="${asset("gift/snowman.svg")}" alt="Snowman"></button>` : ""}<button class="envelope" title="Letters"><img src="${asset("gift/letter.svg")}" alt="Letter"></button></div>`;
