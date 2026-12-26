// File names and skills in a message wear an icon and a colour, with a card on hover.
import { invoke } from "./api";
import { esc } from "./md";
import { env } from "./state";

const TYPES: Record<string, [string, string]> = {
  ts: ["TS", "#3178c6"], js: ["JS", "#c9a227"], mjs: ["JS", "#c9a227"], rs: ["RS", "#c4622d"], py: ["PY", "#3b77a8"], go: ["GO", "#1f97b8"],
  swift: ["SW", "#e05a3a"], kt: ["KT", "#8a5cf6"], java: ["JV", "#b0703a"], c: ["C", "#5c6bc0"], h: ["H", "#7a68b5"], cpp: ["C+", "#4f64c4"],
  css: ["#", "#7a5bd0"], html: ["<>", "#d9622b"], json: ["{}", "#8a8f3c"], toml: ["TM", "#9a6a3a"], yml: ["YM", "#b0536a"], yaml: ["YM", "#b0536a"],
  md: ["MD", "#4f7f8f"], xlsx: ["XL", "#1d7a46"], xlsm: ["XL", "#1d7a46"], ods: ["XL", "#1d7a46"], csv: ["CSV", "#1d7a46"], tsv: ["TSV", "#1d7a46"],
  docx: ["W", "#2b5797"], odt: ["W", "#2b5797"], doc: ["W", "#2b5797"], rtf: ["W", "#2b5797"], pptx: ["P", "#c4502f"], odp: ["P", "#c4502f"], ppt: ["P", "#c4502f"], pdf: ["PDF", "#c0433f"],
  pages: ["Pg", "#d98a2b"], numbers: ["Nb", "#2f9e57"], ipynb: ["NB", "#e07b39"], svg: ["SVG", "#b07a2a"], png: ["IMG", "#6a7f9a"], jpg: ["IMG", "#6a7f9a"], zip: ["ZIP", "#7b7a83"], sh: ["$_", "#4b9a5f"], sql: ["DB", "#a2659a"], lua: ["LU", "#4252b8"], rb: ["RB", "#c0433f"], lean: ["L∃", "#2f8f7f"],
};
const ATOM = '<svg class="ficon" viewBox="0 0 16 16" fill="none" stroke="#4bb8d8" stroke-width="1.1"><ellipse cx="8" cy="8" rx="7" ry="2.7"/><ellipse cx="8" cy="8" rx="7" ry="2.7" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="7" ry="2.7" transform="rotate(120 8 8)"/><circle cx="8" cy="8" r="1.4" fill="#4bb8d8"/></svg>';
const CUBE = '<svg class="ficon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M8 1.5 14 5v6l-6 3.5L2 11V5zM2 5l6 3.5L14 5M8 8.5v6"/></svg>';
/** The badge for a file, by its extension. */
export const icon = (file: string) => {
  const ext = file.split(".").pop()!.toLowerCase(), [short, color] = TYPES[ext] ?? ["·", "#7b7a83"];
  return ext === "tsx" || ext === "jsx" ? ATOM : `<i class="ficon" style="background:${color}">${esc(short)}</i>`;
};
const EXT = Object.keys(TYPES).concat("tsx", "jsx").sort((a, b) => b.length - a.length).join("|");
const FILE = `(?:[\\w.@~-]*/)*[\\w@-][\\w.@-]*\\.(?:${EXT})(?![\\w.-]*\\w)`;

// skills installed for Claude and Codex, read once
export const skills = new Map<string, string>();
export const skillFiles = new Map<string, string>();
let asked: Promise<void> | null = null;
export const loadSkills = () => (asked ??= readSkills());
async function readSkills() {
  for (const dir of [".claude/skills", ".codex/skills", ".agents/skills"]) {
    const list = await invoke<{ name: string; dir: boolean }[]>("fs_list", { path: `${env.home}/${dir}` }).catch(() => []);
    for (const e of (list ?? []).slice(0, 300)) {
      if (!e.dir) continue;
      const text = await invoke<string>("fs_read", { path: `${env.home}/${dir}/${e.name}/SKILL.md` }).catch(() => "");
      const described = /^description:\s*[">|]?-?\s*([\s\S]*?)(?=\n[\w-]+:|\n---)/m.exec(text)?.[1] ?? "";
      if (text) skillFiles.set(e.name, `${env.home}/${dir}/${e.name}/SKILL.md`);
      if (text) skills.set(e.name, described.replace(/\s+/g, " ").replace(/"$/, "").trim().slice(0, 300));
    }
  }
}

// products that only look like files
const NOT_FILES = /^(node|next|vue|nuxt|three|d3|chart|react|express)\.js$/i;

function fileChip(path: string): HTMLElement {
  const b = document.createElement("button");
  b.className = "fchip";
  b.dataset.file = path;
  const name = path.split("/").pop()!;
  b.innerHTML = `${icon(name)}<span>${esc(name)}</span>`;
  return b;
}
function skillChip(name: string): HTMLElement {
  const b = document.createElement("button");
  b.className = "fchip skill";
  b.dataset.skill = name;
  b.innerHTML = `${CUBE}<span>${esc(name)}</span>`;
  return b;
}

export function chips(box: HTMLElement) {
  box.querySelectorAll("code").forEach((code) => {
    if (code.closest("pre")) return;
    const text = code.textContent ?? "";
    if (new RegExp(`^${FILE}$`, "i").test(text)) code.replaceWith(fileChip(text));
    else if (skills.has(text.replace(/^\//, ""))) code.replaceWith(skillChip(text.replace(/^\//, "")));
  });
  // bare names in prose; skills only when hyphenated or written as /name, so ordinary words are left alone
  const named = [...skills.keys()].filter((k) => k.includes("-")).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const find = new RegExp(`(?<=^|[\\s(\\["'])(?:(${FILE})${named.length ? `|/?(${named.join("|")})(?![\\w-])` : ""})`, "gi");
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement!.closest("a, pre, code, button, .katex, .chart, summary, .mention")) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    const text = node.textContent!;
    let last = 0;
    const parts: (string | HTMLElement)[] = [];
    for (const m of text.matchAll(find)) {
      if (m[1] && NOT_FILES.test(m[1])) continue;
      parts.push(text.slice(last, m.index), m[1] ? fileChip(m[1]) : skillChip(m[2]));
      last = m.index! + m[0].length;
    }
    if (parts.length) node.replaceWith(...parts, text.slice(last));
  }
}

export function chipCards(box: HTMLElement) {
  let card: HTMLElement | null = null;
  const drop = () => { card?.remove(); card = null; };
  box.addEventListener("mouseover", (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>(".fchip");
    if (!chip) return;
    drop();
    const skill = chip.dataset.skill;
    card = document.createElement("div");
    card.className = "citecard chipcard";
    card.innerHTML = skill ? `<b>${esc(skill)}</b><small>${esc(skills.get(skill) || "No description is available for this skill.")}</small>`
      : `<b>${esc(chip.textContent!.trim())}</b><small>${esc(chip.dataset.file!)}<br>Click to open it.</small>`;
    document.body.appendChild(card);
    const r = chip.getBoundingClientRect();
    card.style.left = Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8)) + "px";
    card.style.top = (r.top > card.offsetHeight + 10 ? r.top - card.offsetHeight - 6 : r.bottom + 6) + "px";
  });
  box.addEventListener("mouseout", (e) => { if ((e.target as HTMLElement).closest(".fchip")) drop(); });
  box.addEventListener("scroll", drop);
}
