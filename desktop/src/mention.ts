// The menu that opens on @, / or $ in the message box, the marks drawn over what was attached,
// and what gets added to the message when it is sent.
import { invoke } from "./api";
import { icon, loadSkills, skills, skillFiles } from "./chips";
import { I } from "./icons";
import { logo } from "./logo";
import { delegation, Mark, marks, Mentionable } from "./marks";
import { esc } from "./md";
import { catalogNow, loadCatalog } from "./picker";
import { PROVIDERS } from "./providers";
import { Chat, env, newChat, state, ui, usable } from "./state";

let models: Mentionable[] = [];
/** name → [description, file] of the user's own slash commands */
const custom = new Map<string, [string, string]>();
const loaded = new Set<string>();

const BUILT: Record<string, [string, (chat: Chat) => void]> = {
  model: ["Choose the model", (c) => ui.modelPicker(c)],
  new: ["Start a new session", (c) => ui.show(newChat(c.node, c))],
  memory: ["What is remembered", () => ui.prefs("memory")],
  tasks: ["Open the task board", () => document.getElementById("tasks")?.click()],
  usage: ["What is left of each plan", () => document.getElementById("usage")?.click()],
  terminal: ["Open a terminal here", (c) => ui.terminal(c.cwd)],
};

// read afresh each time: the lists arrive after the box is already on screen
function loadModels() {
  const enabled = new Set(usable().map((p) => p.key)), all: Mentionable[] = [];
  void loadCatalog();
  for (const [provider, list] of catalogNow()) {
    if (!enabled.has(provider) || (provider === "gemini" && enabled.has("antigravity"))) continue;
    for (const [model, label, efforts] of list) {
      if (!model) continue;
      let name = provider === "claude" ? `Claude ${label}` : label;
      if (all.some((m) => m.name === name)) name += ` (${PROVIDERS[provider].label})`;
      all.push({ name, provider, model, efforts });
    }
  }
  models = all;
}

async function loadCommands(cwd: string) {
  for (const dir of [`${env.home}/.claude/commands`, `${env.home}/.codex/prompts`, `${cwd}/.claude/commands`]) {
    if (loaded.has(dir)) continue;
    loaded.add(dir);
    for (const e of ((await invoke<{ name: string; dir: boolean }[]>("fs_list", { path: dir }).catch(() => [])) ?? []).slice(0, 200)) {
      if (e.dir || !e.name.endsWith(".md")) continue;
      const file = `${dir}/${e.name}`, text = (await invoke<string>("fs_read", { path: file }).catch(() => "")) ?? "";
      custom.set(e.name.slice(0, -3), [/^description:\s*(.+)$/m.exec(text)?.[1].replace(/^["']|["']$/g, "") ?? "Your command", file]);
    }
  }
}

export const prepare = (cwd: string) => Promise.all([loadSkills(), loadCommands(cwd)]).catch(() => {});
const known = () => { loadModels(); return { models, skills: skills.keys(), commands: [...Object.keys(BUILT), ...custom.keys()] }; };
export const found = (text: string) => marks(text, known());

/** A /command that only does something in the app. True when the text was one. */
export function command(chat: Chat, text: string): boolean {
  const built = BUILT[/^\/([\w-]+)$/.exec(text.trim())?.[1] ?? ""];
  built?.[1](chat);
  return !!built;
}

/** What the assistant is actually sent: commands written out, skills included, mentioned models explained. */
export async function expand(chat: Chat, text: string): Promise<string> {
  await prepare(chat.cwd);
  let out = text;
  const [, name, args = ""] = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text) ?? [];
  if (name && custom.has(name)) {
    const body = (await invoke<string>("fs_read", { path: custom.get(name)![1] })).replace(/^---\n[\s\S]*?\n---\n?/, "");
    out = body.includes("$ARGUMENTS") ? body.replace(/\$ARGUMENTS/g, () => args) : `${body}${args ? `\n\n${args}` : ""}`;
  }
  const marked = found(text);
  for (const skill of new Set(marked.filter((m) => m.kind === "skill").map((m) => m.name))) {
    const file = skillFiles.get(skill)!;
    const body = await invoke<string>("fs_read", { path: file }).catch(() => "");
    // sent whole: not every assistant may read outside the project folder
    out += `\n\n[Follow the “${skill}” skill the user attached. Its files are in ${file.replace(/\/SKILL\.md$/, "")}.]\n<skill name="${skill}">\n${body.slice(0, 20_000)}\n</skill>`;
  }
  return out + delegation(marked, chat.provider, chat.model);
}

/** Running another model needs the shell, which "Ask first" doesn't give. */
export function blocked(chat: Chat, text: string): string {
  if (!text.includes("@") || !delegation(found(text), chat.provider, chat.model)) return "";
  if (chat.kind !== "code") return "Running another model needs a coding session.";
  return state.settings.yolo || PROVIDERS[chat.provider]?.local ? "" : "Switch to Bypass so it can run the other model.";
}

const mark = (m: Mark) => (m.kind === "model" ? logo(m.model!.provider) : m.kind === "file" ? icon(m.name) : "");

/** The same text as the box, coloured, with the logo sitting where the "@" is so nothing moves. */
export function paint(text: string, inMessage = false): string {
  let out = "", last = 0;
  for (const m of found(text)) {
    const sign = text[m.at], picture = sign === "@" ? mark(m) : "";
    out += esc(text.slice(last, m.at)) + `<span class="mention at-${m.kind}" data-p="${m.model?.provider ?? ""}">` +
      (picture ? `<span class="sign">${inMessage ? "" : sign}${picture}</span>` : esc(sign)) + `${esc(text.slice(m.at + 1, m.end))}</span>`;
    last = m.end;
  }
  return out + esc(text.slice(last));
}

type Choice = { icon: string; label: string; note: string; insert?: string; run?: () => void };

const files = new Map<string, { at: number; list: Promise<string[]> }>();
function filesIn(cwd: string): Promise<string[]> {
  const have = files.get(cwd);
  if (have && Date.now() - have.at < 10_000) return have.list;
  const list = invoke<string>("proc_capture", { bin: "git", args: ["-C", cwd, "-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard"] })
    .then((s) => s.split("\n").filter(Boolean))
    .catch(() => invoke<string[]>("agent_list", { root: cwd, path: "" }).then((l) => l.filter((f) => !f.endsWith("/"))).catch(() => []));
  files.set(cwd, { at: Date.now(), list });
  return list;
}

async function choices(chat: Chat, sign: string, query: string): Promise<Choice[]> {
  await prepare(chat.cwd);
  loadModels();
  const q = query.toLowerCase(), has = (s: string) => s.toLowerCase().replace(/\s+/g, "").includes(q);
  if (sign === "$") return [...skills].filter(([n]) => has(n)).slice(0, 40).map(([n, about]) => ({ icon: I.memory, label: n, note: about, insert: `$${n} ` }));
  if (sign === "/") return [
    ...Object.entries(BUILT).filter(([n]) => has(n)).map(([n, [about, run]]) => ({ icon: I.terminal, label: `/${n}`, note: about, run: () => run(chat) })),
    ...[...custom].filter(([n]) => has(n)).map(([n, [about]]) => ({ icon: I.note, label: `/${n}`, note: about, insert: `/${n} ` })),
  ];
  const starts = (m: Mentionable) => (m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) ? 0 : 1);
  const picked = models.filter((m) => has(m.name)).sort((a, b) => starts(a) - starts(b)).slice(0, q ? 8 : 5)
    .map((m) => ({ icon: logo(m.provider), label: m.name, note: PROVIDERS[m.provider].label, insert: `@${m.name} ` }));
  if (chat.kind !== "code") return picked;
  const rank = (f: string) => { const name = f.split("/").pop()!.toLowerCase(); return name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2; };
  const matched = (await filesIn(chat.cwd)).filter((f) => has(f) && !/\s/.test(f)).sort((a, b) => rank(a) - rank(b) || a.length - b.length).slice(0, 30);
  return [...picked, ...matched.map((f) => {
    const cut = f.lastIndexOf("/");
    return { icon: icon(f), label: f.slice(cut + 1), note: cut < 0 ? "" : f.slice(0, cut), insert: `@${/[./]/.test(f) ? f : `./${f}`} ` };
  })];
}

/** Hangs the menu and the marks on a message box. Returns what the box's owner calls. */
export function attach(input: HTMLTextAreaElement, chat: () => Chat) {
  const wrap = input.parentElement!, mirror = wrap.querySelector<HTMLElement>(".mirror")!;
  const menu = document.createElement("div");
  menu.className = "mentions";
  menu.hidden = true;
  wrap.closest(".dock")!.appendChild(menu);
  let shown: Choice[] = [], index = 0, from = 0, asked = 0;

  const close = () => { menu.hidden = true; asked++; };
  const select = () => menu.querySelectorAll("button").forEach((b, i) => { b.classList.toggle("sel", i === index); if (i === index) b.scrollIntoView({ block: "nearest" }); });
  const choose = (c?: Choice) => {
    if (!c) return;
    input.setRangeText(c.insert ?? "", from, input.selectionStart, "end");
    close();
    input.dispatchEvent(new Event("input"));
    input.focus();
    c.run?.();
  };
  const look = async () => {
    const before = input.value.slice(0, input.selectionStart);
    // "/" only starts a message; "@" and "$" work anywhere after a space
    const m = /^(\/)([\w:-]*)$/.exec(before) ?? /(?:^|[\s(])([@$])([^\s@$]*)$/.exec(before);
    if (!m) return close();
    const mine = ++asked;
    const list = await choices(chat(), m[1], m[2]);
    if (mine !== asked) return;
    shown = list;
    from = before.length - m[2].length - 1;
    index = 0;
    menu.hidden = !list.length;
    menu.innerHTML = list.map((c, i) => `<button data-i="${i}">${c.icon}<b>${esc(c.label)}</b><small>${esc(c.note)}</small></button>`).join("");
    select();
  };
  const draw = () => {
    const any = found(input.value).length > 0;
    wrap.classList.toggle("marked", any);
    mirror.innerHTML = any ? paint(input.value) + "\n" : "";
    mirror.scrollTop = input.scrollTop;
  };
  input.addEventListener("input", () => { draw(); void look(); });
  input.addEventListener("scroll", () => (mirror.scrollTop = input.scrollTop));
  input.addEventListener("click", close);
  // the marks sit under the box, so the pointer is matched to them by place
  const hover = (x: number, y: number) => mirror.querySelectorAll(".mention").forEach((m) =>
    m.classList.toggle("hover", [...m.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)));
  input.addEventListener("mousemove", (e) => hover(e.clientX, e.clientY));
  input.addEventListener("mouseleave", () => hover(-1, -1));
  input.addEventListener("blur", () => setTimeout(close, 150));
  menu.addEventListener("mousedown", (e) => e.preventDefault());
  menu.addEventListener("click", (e) => choose(shown[+((e.target as HTMLElement).closest("button")?.dataset.i ?? -1)]));
  void prepare(chat().cwd).then(draw);

  return {
    draw,
    /** True when the menu used the key. */
    key(e: KeyboardEvent): boolean {
      if (menu.hidden || e.isComposing) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { index = (index + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length; select(); }
      else if (e.key === "Enter" || e.key === "Tab") choose(shown[index]);
      else if (e.key === "Escape") close();
      else return false;
      e.preventDefault();
      return true;
    },
  };
}
