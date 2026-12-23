// Preferences: tabs down the left, everything applies as you change it.
import { invoke } from "./api";
import { redraw } from "./chat";
import { I } from "./icons";
import { esc } from "./md";
import { ask, confirmBox, dialog } from "./menu";
import { PROVIDERS } from "./providers";
import { checkForUpdates } from "./updates";
import { pickFolder } from "./projects";
import { applyBackground, BACKGROUNDS, cssFor, hasPicture, setPicture } from "./background";
import { editNodes, env, facts, importTerminalChats, installed, nodes, removeFact, save, shortPath, state, Settings, ui, usable } from "./state";

export const ACTIONS: Record<string, [string, string]> = {
  new: ["New chat", "mod+n"], sidebar: ["Toggle sidebar", "mod+b"], panel: ["Toggle side panel", "mod+\\"],
  activity: ["Activity panel", "mod+shift+a"], changes: ["Changes", "mod+shift+d"], browser: ["Browser", "mod+shift+b"],
  files: ["Files", "mod+shift+f"], terminal: ["Terminal", "mod+j"], sidechat: ["Side chat", "mod+;"],
  model: ["Choose model", "mod+k"], prefs: ["Settings", "mod+,"],
};
export const combo = (action: string) => state.settings.keys[action] || ACTIONS[action]?.[1] || "";
export const pretty = (c: string) => env.os === "macos"
  ? c.split("+").map((k) => ({ mod: "⌘", shift: "⇧", alt: "⌥" }[k] ?? k.toUpperCase())).sort((a) => (a === "⇧" ? -1 : 0)).join("")
  : c.split("+").map((k) => (k === "mod" ? "Ctrl" : k[0].toUpperCase() + k.slice(1))).join("+");
export const comboOf = (e: KeyboardEvent) =>
  [(env.os === "macos" ? e.metaKey : e.ctrlKey) ? "mod" : "", e.shiftKey ? "shift" : "", e.altKey ? "alt" : "", e.key.toLowerCase()].filter(Boolean).join("+");

export function applyLook() {
  const s = state.settings;
  const dark = s.theme === "dark" || (s.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.body.dataset.theme = dark ? "dark" : "light";
  document.body.classList.toggle("compact", s.compact);
  document.documentElement.style.setProperty("--accent", s.accent);
  document.documentElement.style.setProperty("--fs", s.fontSize + "px");
  applyBackground();
}

export const INSTALL: Record<string, [string, string]> = {
  claude: ["npm install -g @anthropic-ai/claude-code", "claude"], codex: ["npm install -g @openai/codex", "codex login"],
  gemini: ["npm install -g @google/gemini-cli", "gemini"], antigravity: ["curl -fsSL https://antigravity.google/cli/install.sh | bash", "agy"],
  opencode: ["npm install -g opencode-ai", "opencode auth login"], qwen: ["npm install -g @qwen-code/qwen-code", "qwen"],
  ollama: ["https://ollama.com/download", "ollama list"], lmstudio: ["https://lmstudio.ai", "lms server start"],
};
const PASTE_PROMPT = "List everything you remember about me: who I am, my preferences, my projects, and corrections I've given you. One fact per line, no commentary. Leave out passwords, keys and other secrets.";
const SECRET = /(sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY|(password|passwd|api[_-]?key|token|secret)\s*[:=]\s*\S+)/i;

const TABS = [["general", "General"], ["appearance", "Appearance"], ["providers", "Providers"], ["chat", "Chat"], ["memory", "Memory"],
  ["rules", "Rules"], ["permissions", "Permissions"], ["terminal", "Terminal"], ["browser", "Browser"], ["shortcuts", "Shortcuts"], ["data", "Data"], ["about", "About"]];

const field = (title: string, help: string, control: string) =>
  `<div class="field"><div><b>${title}</b>${help ? `<p>${help}</p>` : ""}</div>${control}</div>`;
const toggle = (key: keyof Settings) => `<button class="switch ${state.settings[key] ? "on" : ""}" data-toggle="${key}"></button>`;
const select = (key: keyof Settings, options: [string, string][]) =>
  `<select data-set="${key}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(state.settings[key]) === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
const text = (key: keyof Settings, placeholder = "") => `<input data-set="${key}" value="${esc(String(state.settings[key]))}" placeholder="${esc(placeholder)}" spellcheck="false">`;

/** Lists what an import would add. Nothing is saved until it has been shown with a checkbox. */
export function reviewImport(found: HTMLElement, lines: { text: string; from: string }[], list: string[], saved: () => void) {
  const known = new Set(list.map((l) => l.toLowerCase().trim()));
  const fresh = lines.map((l) => ({ ...l, text: l.text.replace(/^\s*([-*•]|\d+\.)\s+/, "").trim().slice(0, 400) }))
    // several tools often keep copies of the same note: offer each line once
    .filter((l) => l.text.length > 3 && !l.text.startsWith("#") && !SECRET.test(l.text) && !known.has(l.text.toLowerCase()) && !!known.add(l.text.toLowerCase()))
    .slice(0, 300);
  found.innerHTML = fresh.length
    ? fresh.map((l) => `<label class="check"><input type="checkbox" checked value="${esc(l.text)}"><span>${esc(l.text)} <small>${esc(l.from)}</small></span></label>`).join("") + '<button class="primary">Save checked facts</button>'
    : '<p class="none">Nothing new to import.</p>';
  found.querySelector("button")?.addEventListener("click", async () => {
    const chosen = Array.from(found.querySelectorAll<HTMLInputElement>("input:checked"), (i) => `- ${i.value}\n`);
    if (chosen.length) await invoke("memory_append", { text: "\n" + chosen.join("") });
    saved();
  });
}

let openDialog: HTMLElement | null = null;

export function preferences(tab = "general") {
  if (openDialog?.isConnected) openDialog.parentElement!.remove();
  const d = dialog(`<nav><h3>Settings</h3>${TABS.map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join("")}</nav>
    <section></section><button class="icon close" title="Close">${I.close}</button>`, "prefs");
  openDialog = d.el;
  const page = d.el.querySelector("section")!;
  d.el.querySelector(".close")!.addEventListener("click", d.close);
  d.el.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab!)));

  const changed = () => { save(); applyLook(); redraw(); ui.refresh(); };

  const show = async (name: string) => {
    tab = name;
    d.el.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.tab === name));
    const s = state.settings;
    let html = `<h2>${TABS.find(([k]) => k === name)![1]}</h2>`;
    if (name === "general") html +=
      field("Start in", "Code groups chats by project and folder. Chat is a plain list.", select("mode", [["code", "Code"], ["chat", "Chat"]])) +
      field("Default folder", "Where chats without a project run.", `<button id="homepick">${esc(shortPath(s.home || env.home))}</button>`) +
      field("Default assistant", "", select("provider", usable().map((p) => [p.key, p.label]))) +
      field("Setup", "Go through the welcome steps again.", `<button id="setup">Run setup</button>`);
    if (name === "appearance") html +=
      field("Theme", "", select("theme", [["system", "Match system"], ["dark", "Dark"], ["light", "Light"]])) +
      field("Accent colour", "", `<input type="color" data-set="accent" value="${esc(s.accent)}">`) +
      field("Text size", "", select("fontSize", [["13", "Small"], ["14", "Default"], ["15", "Large"], ["16", "Larger"]])) +
      field("Compact lists", "Tighter rows in the sidebar.", toggle("compact")) +
      `<h3>Background</h3><div class="swatches">${[...BACKGROUNDS, ["color", "Colour"], ["image", "Your picture"]].map(([k, l]) =>
        `<button class="swatch ${s.bg === k ? "on" : ""}" data-bg="${k}" style="background-image:${esc(cssFor(k))}"><span>${l}</span></button>`).join("")}</div>
      <input type="file" id="picture" accept="image/*" hidden>` +
      (s.bg === "color" ? field("Background colour", "", `<input type="color" data-set="bgColor" value="${esc(s.bgColor)}">`) : "") +
      (s.bg === "image" ? field("Your picture", "", `<button id="repick">Choose another…</button>`) : "") +
      (s.bg !== "none" ? field("Fade", "How much the background is toned down behind text.", `<input type="range" min="0" max="95" data-range="bgDim" value="${s.bgDim}">`) +
        field("Blur", "", `<input type="range" min="0" max="30" data-range="bgBlur" value="${s.bgBlur}">`) +
        field("Glass panels", "Let the background show through the sidebar and boxes.", toggle("glass")) : "");
    if (name === "providers") html += `<p class="none">Each tool uses its own sign-in. No API keys are stored here.</p>` +
      Object.values(PROVIDERS).map((p) => {
        const have = installed().includes(p), on = !s.disabled.includes(p.key);
        return `<div class="card" data-p="${p.key}"><div class="head"><i style="background:${p.color}"></i><b>${p.label}</b>
          <small>${have ? (p.local ? "On this computer" : "Installed") : "Not installed"}</small><span class="grow"></span>
          ${have ? `<button data-run="${esc(INSTALL[p.key][1])}">${p.local ? "Open terminal" : "Sign in"}</button><button class="switch ${on ? "on" : ""}" data-enable></button>`
                 : `<button data-copy="${esc(INSTALL[p.key][0])}">Copy install ${INSTALL[p.key][0].startsWith("http") ? "link" : "command"}</button>`}</div>
          ${have && on ? `<div class="field"><div><b>Default model</b></div><select data-model><option value="">Default</option></select></div>` : ""}
          ${p.local ? `<div class="field"><div><b>Server address</b></div>${text(p.key as "ollama" | "lmstudio")}</div>` : ""}</div>`;
      }).join("");
    if (name === "chat") html +=
      field("Name chats automatically", "Claude, Codex, Ollama and LM Studio write a short title after the first reply. It uses a little of your allowance.", toggle("autoName")) +
      field("Enter sends", "Off: ⌘/Ctrl+Enter sends and Enter adds a line.", toggle("enterSends")) +
      field("Show tool calls", "The files read and commands run while answering.", toggle("showTools"));
    if (name === "memory") {
      const list = await facts();
      html += field("Share memory with every assistant", "These facts are sent at the start of each conversation.", toggle("memory")) +
        `<div class="row"><input id="fact" placeholder="Add a fact about you or your work"><button class="primary" id="add">Add</button></div>
        <div class="facts">${list.map((f, i) => `<div><span>${esc(f)}</span><button class="icon" data-forget="${i}" title="Forget">${I.close}</button></div>`).join("") || '<p class="none">Nothing remembered yet.</p>'}</div>
        <h3>Import from another assistant</h3><p class="none">Copy the prompt, paste it into ChatGPT, Claude or Gemini, then paste the reply below. You choose what's kept.</p>
        <div class="row"><button id="copy">Copy prompt</button><button id="scan">Scan this computer</button></div>
        <textarea id="paste" rows="4" placeholder="Paste the reply here, one fact per line"></textarea>
        <div class="row"><button id="review">Review</button></div><div class="found"></div>`;
    }
    if (name === "rules") {
      const all = Object.values(nodes).filter((n) => n.kind !== "folder");
      html += `<h3>Every chat</h3><textarea data-set="instructions" rows="7" placeholder="e.g. Be concise. Ask before adding dependencies.">${esc(s.instructions)}</textarea>
        <h3>Per section and project</h3><p class="none">Added on top for chats filed there.</p>` +
        (all.filter((n) => n.instructions).map((n) => `<div class="field"><div><b>${esc(n.name)}</b><p>${esc(n.instructions!.slice(0, 160))}</p></div><button data-rule="${n.id}">Edit</button></div>`).join("")) +
        `<div class="row"><select id="node">${all.map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join("")}</select><button id="addrule">Add rules…</button></div>`;
    }
    if (name === "permissions") html +=
      field("Bypass permissions", "Assistants run commands and edit files without asking, and without a sandbox. Off: they may edit files in the chat's folder.", toggle("yolo"));
    if (name === "terminal") html += field("Text size", "Applies to new terminals.", select("termFontSize", [["11", "11"], ["12", "12"], ["13", "13"], ["14", "14"], ["16", "16"]]));
    if (name === "browser") html +=
      field("Search with", "", select("search", [["https://duckduckgo.com/?q=", "DuckDuckGo"], ["https://www.google.com/search?q=", "Google"], ["https://www.bing.com/search?q=", "Bing"], ["https://search.brave.com/search?q=", "Brave"]])) +
      field("Home page", "Opened in a new browser tab.", text("homepage", "https://… or localhost:3000"));
    if (name === "shortcuts") html += `<p class="none">Click a shortcut, then press the new keys. Esc cancels.</p>` +
      Object.entries(ACTIONS).map(([a, [label]]) => field(label, "", `<button class="key" data-key="${a}">${esc(pretty(combo(a)))}</button>`)).join("") +
      `<div class="row"><button id="resetkeys">Reset shortcuts</button></div>`;
    if (name === "data") html +=
      field("Chats", `${state.chats.filter((c) => c.messages.length).length} saved. Shared folder: ~/.config/aiterm`, `<button id="export">Copy all as JSON</button>`) +
      field("Terminal version", "Bring over chats made in the terminal app.", `<button id="reimport">Import chats</button>`) +
      field("Delete all chats", "Memory and files on disk are kept.", `<button class="warn" id="wipe">Delete…</button>`);
    if (name === "about") html += field("Harnesser", `Version ${esc(await invoke<string>("app_version").catch(() => ""))}`, `<button id="check">Check for updates</button>`) +
      field("Check automatically", "Looks on GitHub for a newer release.", toggle("autoUpdate")) + field("This computer", `${env.os} ${env.arch}`, "") +
      field("Found", installed().map((p) => p.label).join(", ") || "No assistants", "") + field("Home", shortPath(env.home), "");
    if (tab !== name) return;
    page.innerHTML = html;
    page.scrollTop = 0;
    bind(name);
  };

  const bind = (name: string) => {
    const s = state.settings;
    const on = (sel: string, type: string, fn: (el: any) => void) => page.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener(type, () => fn(el)));
    on("[data-toggle]", "click", (el) => { const k = el.dataset.toggle as "yolo"; s[k] = !s[k]; el.classList.toggle("on", s[k]); changed(); });
    on("[data-set]", "change", (el) => {
      const k = el.dataset.set as keyof Settings;
      (s as any)[k] = typeof s[k] === "number" ? +el.value : k === "instructions" ? el.value.slice(0, 8000) : el.value.trim();
      changed();
    });
    on("[data-run]", "click", (el) => { d.close(); ui.terminal(s.home || env.home, el.dataset.run); });
    on("[data-copy]", "click", (el) => { navigator.clipboard.writeText(el.dataset.copy); el.textContent = "Copied"; });
    on("[data-enable]", "click", (el) => {
      const key = el.closest("[data-p]").dataset.p;
      s.disabled = s.disabled.includes(key) ? s.disabled.filter((k) => k !== key) : [...s.disabled, key];
      changed(); show(name);
    });
    page.querySelectorAll<HTMLSelectElement>("[data-model]").forEach(async (el) => {
      const key = el.closest<HTMLElement>("[data-p]")!.dataset.p!;
      const models = await PROVIDERS[key].models(s).catch(() => []);
      el.innerHTML = '<option value="">Default</option>' + models.filter(([v]) => v).map(([v, l]) => `<option value="${esc(v)}" ${s.models[key] === v ? "selected" : ""}>${esc(l)}</option>`).join("");
      el.addEventListener("change", () => { s.models[key] = el.value; save(); });
    });
    on("[data-rule]", "click", async (el) => { await editRule(el.dataset.rule); });
    on("#addrule", "click", () => editRule(page.querySelector<HTMLSelectElement>("#node")!.value));
    on("[data-key]", "click", (el) => {
      el.textContent = "Press keys…";
      const catcher = (e: KeyboardEvent) => {
        if (["Meta", "Control", "Shift", "Alt"].includes(e.key)) return;
        e.preventDefault(); e.stopImmediatePropagation();
        removeEventListener("keydown", catcher, true);
        const c = comboOf(e);
        if (e.key !== "Escape" && c.startsWith("mod+")) {
          for (const a of Object.keys(ACTIONS)) if (combo(a) === c && a !== el.dataset.key) s.keys[a] = "none";
          s.keys[el.dataset.key] = c;
          changed();
        }
        show(name);
      };
      addEventListener("keydown", catcher, true);
    });
    on("#setup", "click", () => { d.close(); dispatchEvent(new Event("setup")); });
    const choosePicture = () => page.querySelector<HTMLInputElement>("#picture")!.click();
    on("[data-bg]", "click", (el) => {
      if (el.dataset.bg === "image" && !hasPicture()) return choosePicture();
      s.bg = el.dataset.bg; changed(); show(name);
    });
    on("#repick", "click", choosePicture);
    on("#picture", "change", async (el) => {
      if (!el.files?.[0]) return;
      try { await setPicture(el.files[0]); s.bg = "image"; changed(); show(name); }
      catch { el.insertAdjacentHTML("afterend", '<p class="none">That file could not be read as a picture.</p>'); }
    });
    on("[data-range]", "input", (el) => { (s as any)[el.dataset.range] = +el.value; changed(); });
    on("#check", "click", async (el) => {
      el.textContent = "Checking…";
      el.textContent = await checkForUpdates().catch(() => "Couldn't check. Try again");
    });
    on("#homepick", "click", async () => { const p = await pickFolder(); if (p) { s.home = p; changed(); show(name); } });
    on("#resetkeys", "click", () => { s.keys = {}; changed(); show(name); });
    on("#export", "click", (el) => { navigator.clipboard.writeText(JSON.stringify(state.chats.filter((c) => c.messages.length), null, 1)); el.textContent = "Copied"; });
    on("#reimport", "click", async (el) => { const n = await importTerminalChats(); el.textContent = `Imported ${n}`; changed(); });
    on("#wipe", "click", async () => {
      if (!(await confirmBox("Delete all chats?", "This can't be undone."))) return;
      d.close();
      dispatchEvent(new Event("wipe"));
    });
    if (name === "memory") bindMemory();
  };

  const editRule = async (id: string) => {
    const n = nodes[id];
    if (!n) return;
    const v = await ask(`Rules for ${n.name}`, n.instructions ?? "", true);
    if (v !== null) { await editNodes((all) => { if (all[id]) all[id].instructions = v.slice(0, 8000); }); show("rules"); }
  };

  const bindMemory = async () => {
    const list = await facts();
    const q = <T extends HTMLElement = HTMLElement>(s: string) => page.querySelector<T>(s)!;
    const addFact = async () => {
      const v = q<HTMLInputElement>("#fact").value.trim();
      if (v && !SECRET.test(v)) { await invoke("memory_append", { text: `\n- ${v}\n` }); show("memory"); }
    };
    q("#add").addEventListener("click", addFact);
    q("#fact").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") addFact(); });
    page.querySelectorAll<HTMLElement>("[data-forget]").forEach((b) => b.addEventListener("click", async () => { await removeFact(list[+b.dataset.forget!]); show("memory"); }));
    q("#copy").addEventListener("click", () => { navigator.clipboard.writeText(PASTE_PROMPT); q("#copy").textContent = "Copied"; });
    const review = (lines: { text: string; from: string }[]) => reviewImport(q(".found"), lines, list, () => show("memory"));
    q("#review").addEventListener("click", () => review(q<HTMLTextAreaElement>("#paste").value.split("\n").map((t) => ({ text: t, from: "pasted" }))));
    q("#scan").addEventListener("click", async () => {
      const files = await invoke<{ source: string; text: string }[]>("import_scan");
      review(files.flatMap((f) => f.text.replace(/^---[\s\S]*?\n---/, "").split("\n").map((t) => ({ text: t, from: f.source }))));
    });
  };

  show(tab);
}
