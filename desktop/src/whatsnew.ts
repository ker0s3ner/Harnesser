// What changed, shown once on the first launch of each new version (and from Settings → About).
import { version } from "../package.json";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { save, state } from "./state";

type Release = { version: string; groups: [title: string, items: string[]][] };
// newest first: add the next version on top when bumping package.json
const RELEASES: Release[] = [
  { version: "0.4.4", groups: [
    ["New", [
      "This screen: after each update, it says what changed.",
      "Usage → Limits shows Claude, Codex and Antigravity together, with what is coming back when. Click the little bars by the model name to get there.",
      "Claude's and Antigravity's limits are read when you open the screen, not only after a reply.",
    ]],
    ["Fixed", [
      "What you have typed stays with its chat when you switch away, attached pictures included.",
      "“Show more” on a list of changed files stays at the bottom, and can fold the list again.",
      "Binary files say so instead of “+0 −0”.",
    ]],
  ] },
  { version: "0.4.3", groups: [
    ["New", [
      "Snow settles along the window and the message box, and the snowball falls properly.",
      "The fox and friends are back on the message box, the bots are in the model menu, and there is a new loading screen.",
    ]],
    ["Fixed", [
      "The stop button and Esc end a reply.",
      "A chat opens at the last message you sent.",
      "The model menu opens at once.",
    ]],
  ] },
];

export function showWhatsNew(releases = RELEASES.slice(0, 1)) {
  const d = dialog(`<header><h2>What's new in Harnesser ${esc(releases[0].version)}</h2><button class="icon" data-close title="Close">${I.close}</button></header>
    <div class="letters">${releases.map((r, i) => (i ? `<h3>Also new since ${esc(r.version)}</h3>` : "") + r.groups.map(([title, items]) =>
      `<article><h3>${esc(title)}</h3><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></article>`).join("")).join("")}</div>
    <footer><span></span><button class="primary" data-close>Got it</button></footer>`, "sheet-dialog");
  d.el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", d.close));
}

const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;

/** Once per version. Someone who has only just installed has nothing to compare with, so is told nothing. */
export function greetUpdate(fresh: boolean) {
  const seen = state.settings.seenVersion;
  if (seen === version) return;
  state.settings.seenVersion = version;
  save();
  if (fresh) return;
  // versions before this one didn't note what they had seen: show this release and the last
  const missed = RELEASES.filter((r) => !seen || newer(r.version, seen));
  if (missed.length) showWhatsNew(seen ? missed : missed.slice(0, 2));
}
