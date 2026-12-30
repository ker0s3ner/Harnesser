// Preferences: tabs down the left, everything applies as you change it.
import qrcode from "qrcode-generator";
import { bindImportChats, IMPORT_CHATS } from "./importview";
import { showWhatsNew } from "./whatsnew";
import { invoke } from "./api";
import { redraw } from "./chat";
import { I } from "./icons";
import { esc } from "./md";
import { ask, confirmBox, dialog } from "./menu";
import { AGENTS, BUILT_IN, PROVIDERS, words as partsOf } from "./providers";
import { checkForUpdates } from "./updates";
import { trackerStatus } from "./pages";
import { pickFolder, projectDialog } from "./projects";
import { applySeason } from "./season";
import { models } from "./modelsview";
import { download } from "./voice";
import { facts } from "./memory";
import { memoryView } from "./memoryview";
import { SECRET } from "./topics";
import { editLayout } from "./layout";
import { applyBackground, BACKGROUNDS, cssFor, hasPicture, pictureKind, setPicture } from "./background";
import { DEFAULT_SETTINGS, editNodes, env, foldersOf, importTerminalChats, installed, nodes, save, shortPath, state, Settings, ui, usable, lookForAgents } from "./state";

export const ACTIONS: Record<string, [string, string]> = {
  palette: ["Search chats and commands", "mod+p"],
  new: ["New chat", "mod+n"], sidebar: ["Toggle sidebar", "mod+b"], panel: ["Toggle side panel", "mod+\\"],
  activity: ["Activity panel", "mod+shift+a"], changes: ["Changes", "mod+shift+d"], browser: ["Browser", "mod+shift+b"],
  files: ["Files", "mod+shift+f"], terminal: ["Terminal", "mod+j"], sidechat: ["Side chat", "mod+;"],
  model: ["Choose model", "mod+k"], find: ["Find in chat", "mod+f"], prefs: ["Settings", "mod+,"],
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
  document.body.classList.toggle("wrap", s.wrap);
  const root = document.documentElement.style;
  s.uiFont ? root.setProperty("--ui-font", `"${s.uiFont}", system-ui, sans-serif`) : root.removeProperty("--ui-font");
  s.monoFont ? root.setProperty("--mono-font", `"${s.monoFont}", ui-monospace, monospace`) : root.removeProperty("--mono-font");
  root.setProperty("--mono-size", s.monoSize + "px");
  root.setProperty("--side", s.sideWidth + "px");
  root.setProperty("--col", s.colWidth + "px");
  root.setProperty("--col-at", String(s.colAt / 100));
  root.setProperty("--lift", s.boxLift + "px");
  root.setProperty("--start-y", s.startY + "vh");
  root.setProperty("--sun-x", s.sunX + "vw");
  root.setProperty("--sun-y", s.sunY + "vh");
  root.setProperty("--sun-size", s.sunSize + "px");
  document.body.classList.toggle("side-right", s.sideRight);
  document.body.classList.toggle("no-sun", s.sunOff);
  document.documentElement.style.setProperty("--accent", s.accent);
  document.documentElement.style.setProperty("--fs", s.fontSize + "px");
  applyBackground();
  applySeason();
}

export const INSTALL: Record<string, [string, string]> = {
  claude: ["npm install -g @anthropic-ai/claude-code", "claude"], codex: ["npm install -g @openai/codex", "codex login"],
  gemini: ["npm install -g @google/gemini-cli", "gemini"], antigravity: ["curl -fsSL https://antigravity.google/cli/install.sh | bash", "agy"],
  opencode: ["npm install -g opencode-ai", "opencode auth login"], qwen: ["npm install -g @qwen-code/qwen-code", "qwen"],
  ollama: ["https://ollama.com/download", "ollama list"], lmstudio: ["https://lmstudio.ai", "lms server start"], aider: ["uv tool install aider-chat", "aider"],
  ...Object.fromEntries(Object.values(AGENTS).map((a) => [a.key, [a.install, a.signin] as [string, string]])),
};
const PASTE_PROMPT = "List everything you remember about me: who I am, my preferences, my projects, and corrections I've given you. One fact per line, no commentary. Leave out passwords, keys and other secrets.";

const GROUPS: [string, [string, string, string][]][] = [
  ["", [["general", "General", "gear"], ["appearance", "Appearance", "eye"], ["chat", "Chat", "chat"], ["shortcuts", "Keybindings", "tasks"]]],
  ["Agents", [["providers", "Providers", "shield"], ["models", "Models", "file"], ["voice", "Voice", "mic"], ["memory", "Memory", "memory"], ["rules", "Rules", "note"], ["permissions", "Permissions", "shield"], ["terminal", "Terminal", "terminal"], ["browser", "Browser", "globe"]]],
  ["Code", [["projects", "Projects", "folder"], ["source", "Source control", "branch"]]],
  ["App", [["remote", "Phone & web", "globe"], ["data", "Maintenance", "retry"], ["experimental", "Experimental", "gear"], ["about", "About", "note"], ["archive", "Archive", "file"]]],
];
const TABS = GROUPS.flatMap(([, tabs]) => tabs);
const FONTS = ["Helvetica Neue", "Avenir Next", "Verdana", "Georgia", "Segoe UI"], MONOS = ["SF Mono", "Menlo", "Monaco", "Courier New", "Consolas"];
const SOURCES: [string, string, string, [string, string, string][]][] = [
  ["github", "GitHub", "Uses the GitHub command line tool. Sign in with gh auth login.", []],
  ["gitlab", "GitLab", "A personal access token with the read_api scope.", [["host", "https://gitlab.com", "text"], ["token", "Access token", "password"]]],
  ["jira", "Jira", "Jira Cloud. Create an API token at id.atlassian.com → Security → API tokens. Shows unfinished issues assigned to you.", [["host", "yourteam.atlassian.net", "text"], ["email", "Account email", "text"], ["token", "API token", "password"]]],
  ["linear", "Linear", "A personal API key from Linear → Settings → Security & access. Shows unfinished issues assigned to you.", [["token", "API key", "password"]]],
];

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

/** Agents that could be added: how to get each, and a place for one of your own. */
function moreAgents(): string {
  const rest = Object.values(AGENTS).filter((a) => !a.custom && !installed().some((p) => p.key === a.key)).sort((a, b) => a.label.localeCompare(b.label));
  return `<details class="more-agents"><summary>${rest.length} more agents you can install</summary>
    <input id="agentfind" type="search" placeholder="Find an agent" spellcheck="false">
    ${rest.map((a) => `<div class="row" data-agent="${esc(`${a.label} ${a.key}`.toLowerCase())}"><b>${esc(a.label)}</b><span class="grow"></span><button data-copy="${esc(a.install)}">Copy install ${a.install.startsWith("http") ? "link" : "command"}</button></div>`).join("")}</details>
    <h3>Your own agent</h3><p class="none">Any command that speaks the Agent Client Protocol. It runs on this computer with your own access, so add only programs you trust.</p>
    <div class="connect"><input id="agentname" placeholder="Name" spellcheck="false"><input id="agentcommand" placeholder="my-agent --acp" spellcheck="false" autocomplete="off"><button class="primary" id="addagent">Add</button></div>`;
}

/** The pairing link as a picture a phone camera can read. */
function qr(text: string): string {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
}

let openDialog: HTMLElement | null = null;

export function preferences(tab = "general") {
  if (openDialog?.isConnected) openDialog.parentElement!.remove();
  const d = dialog(`<nav><input type="search" placeholder="Search settings" spellcheck="false">${GROUPS.map(([g, tabs], i) =>
      `${g ? `<h4>${g}</h4>` : i ? "<h4>&nbsp;</h4>" : ""}${tabs.map(([k, l, icon]) => `<button data-tab="${k}">${I[icon as keyof typeof I]}<span>${l}</span></button>`).join("")}`).join("")}</nav>
    <div class="main"><header class="bar"><span class="crumb">Settings</span><i>/</i><span id="where"></span><span class="grow"></span>
      <button data-defaults>Restore defaults</button><button class="icon close" title="Close">${I.close}</button></header><section></section></div>`, "full prefs");
  openDialog = d.el;
  const page = d.el.querySelector("section")!;
  d.el.querySelector(".close")!.addEventListener("click", d.close);
  d.el.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => show(b.dataset.tab!)));
  // search looks through every page's labels, not just the page names
  const words: Record<string, string> = { general: "start folder assistant notifications sidebar confirmations delete order", appearance: "theme accent font size wrap compact background wallpaper layout move resize",
    chat: "name enter send tool calls", shortcuts: "keyboard shortcuts keys", providers: "claude codex gemini opencode ollama sign in model update", memory: "facts topics import remember forget",
    rules: "instructions", permissions: "bypass sandbox yolo", terminal: "text size", browser: "search engine home page", projects: "folders", source: "github gitlab token issues pull requests",
    data: "export import delete chats chatgpt claude gemini codex", remote: "phone android web browser remote tailscale qr pair", models: "ollama hugging face download gguf local", voice: "dictation microphone speech whisper language", experimental: "beta preview split threads project diversion", about: "version updates", archive: "archived chats restore" };
  d.el.querySelector<HTMLInputElement>("nav input")!.addEventListener("input", (e) => {
    const q = (e.target as HTMLInputElement).value.trim().toLowerCase();
    d.el.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => { b.hidden = !!q && !`${b.textContent} ${words[b.dataset.tab!]}`.toLowerCase().includes(q); });
    d.el.querySelectorAll<HTMLElement>("nav h4").forEach((h) => { h.hidden = !!q; });
  });
  d.el.querySelector("[data-defaults]")!.addEventListener("click", async () => {
    if (!(await confirmBox("Restore default settings?", "Chats, projects, memory and connections are kept.", "Restore"))) return;
    const { onboarded, folded, instructions, prices } = state.settings;
    state.settings = { ...DEFAULT_SETTINGS(), onboarded, folded, instructions, prices };
    changed();
    show(tab);
  });

  const changed = () => { save(); applyLook(); redraw(); ui.refresh(); };

  const show = async (name: string) => {
    tab = name;
    d.el.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.tab === name));
    const s = state.settings;
    d.el.querySelector("#where")!.textContent = TABS.find(([k]) => k === name)![1];
    let html = "";
    if (name === "general") html +=
      field("Start in", "Chat and Code keep separate conversations. Code works in your projects and folders; Chat is a plain list.", select("mode", [["code", "Code"], ["chat", "Chat"]])) +
      field("Default folder", "Where chats without a project run.", `<button id="homepick">${esc(shortPath(s.home || env.home))}</button>`) +
      field("Default assistant", "", select("provider", usable().map((p) => [p.key, p.label]))) +
      field("Setup", "Go through the welcome steps again.", `<button id="setup">Run setup</button>`) +
      `<h3>Notifications</h3>` +
      field("System notifications", "Tell you when a reply finishes while Harnesser is in the background.", toggle("notify")) +
      field("In-app notifications", "Show a note when another chat finishes while you're here.", toggle("toasts")) +
      `<h3>Sidebar</h3>` +
      [["prs", "Pull requests"], ["issues", "Issues"], ["tasks", "Tasks"], ["usage", "Usage"]].map(([k, l]) => field(`${l} button`, "In the bottom bar.", `<button class="switch ${s.hideNav.includes(k) ? "" : "on"}" data-nav="${k}"></button>`)).join("") +
      field("Organize sessions", "By project, or one list by activity: what needs you first, running ones under Working.", select("organize", [["project", "By project"], ["activity", "By activity"]])) +
      field("Project order", "", select("projectOrder", [["name", "As created"], ["recent", "Last used"]])) +
      field("Settle sessions", "Coding sessions left alone this long move to Settled.", select("settleDays", [["0", "Never"], ["1", "After 1 day"], ["3", "After 3 days"], ["7", "After a week"]])) +
      `<h3>Confirmations</h3>` +
      field("Delete confirmation", "Ask before deleting a chat.", toggle("confirmDelete")) +
      field("Terminal close confirmation", "Ask before closing a terminal and stopping what runs in it.", toggle("confirmTerminal"));
    if (name === "appearance") html +=
      field("Theme", "", select("theme", [["system", "Match system"], ["dark", "Dark"], ["light", "Light"]])) +
      field("Accent colour", "", `<input type="color" data-set="accent" value="${esc(s.accent)}">`) +
      field("Text size", "", select("fontSize", [["13", "Small"], ["14", "Default"], ["15", "Large"], ["16", "Larger"]])) +
      field("Compact lists", "Tighter rows in the sidebar.", toggle("compact")) +
      `<h3>Typography</h3>` +
      field("Interface font", "Everything outside code and the terminal.", select("uiFont", [["", "System"], ...FONTS.map((f) => [f, f] as [string, string])])) +
      `<div class="sample">Fix the flaky test and line up the header before shipping.</div>` +
      field("Monospace font", "Code blocks and new terminals.", select("monoFont", [["", "System"], ...MONOS.map((f) => [f, f] as [string, string])])) +
      field("Monospace size", "", select("monoSize", [["11", "11 px"], ["12.5", "12.5 px"], ["13", "13 px"], ["14", "14 px"], ["16", "16 px"]])) +
      `<pre class="sample">function greet(name: string) {\n  return \`Hello, \${name}\`; // 0O 1lI\n}</pre>` +
      field("Word wrap", "Wrap long lines in code blocks.", toggle("wrap")) +
      field("Season", "A sun, falling leaves, snow or grass. Automatic follows the date (northern hemisphere).", select("season", [["auto", "Automatic"], ["spring", "Spring"], ["summer", "Summer"], ["autumn", "Autumn"], ["winter", "Winter"], ["off", "Off"]])) +
      `<h3>Layout</h3>` +
      field("Your layout", "Drag and resize the sidebar, the chat, the message box and the background right on the screen.", `<button class="primary" id="editlayout">Edit layout</button>`) +
      `<h3>Background</h3><div class="swatches">${[...BACKGROUNDS, ["color", "Colour"], ["image", "Your own"]].map(([k, l]) =>
        `<button class="swatch ${s.bg === k ? "on" : ""} ${k === "image" && pictureKind() === "video" ? "video" : ""}" data-bg="${k}" style="background-image:${esc(cssFor(k))}" ${k === "image" ? `title="Your picture, GIF or video"` : ""}><span>${l}</span></button>`).join("")}</div>
      <input type="file" id="picture" accept="image/*,image/gif,video/mp4,video/webm,video/quicktime" hidden>` +
      (s.bg === "color" ? field("Background colour", "", `<input type="color" data-set="bgColor" value="${esc(s.bgColor)}">`) : "") +
      (s.bg === "image" ? field("Your picture, GIF or video", "", `<button id="repick">Choose another…</button>`) : "") +
      (s.bg !== "none" ? field("Fade", "How much the background is toned down behind text.", `<input type="range" min="0" max="95" data-range="bgDim" value="${s.bgDim}">`) +
        field("Blur", "", `<input type="range" min="0" max="30" data-range="bgBlur" value="${s.bgBlur}">`) +
        field("Glass panels", "Let the background show through the sidebar and boxes.", toggle("glass")) +
        field("Animate", "A slow drift, so it's never quite still. Off while the whole picture is shown.", toggle("bgAnimate")) : "");
    if (name === "providers") html += `<p class="none">Each tool uses its own sign-in. No API keys are stored here.</p><h3>When a plan runs out</h3>` +
      field("Automatic handoff", "Carry on with another assistant, with the conversation so far. The one with the most left goes first.", toggle("handoff")) +
      field("Fall back to local models", "When every plan is spent, use a model on this computer. It is slower and less capable.", toggle("localFallback")) +
      field("Local model", "Used for the fallback.", `<select data-set="localModel"><option value="">First available</option></select>`) +
      field("Local model memory", "How much a local model can hold at once. More needs more RAM.", select("localContext", [["8192", "8k"], ["16384", "16k"], ["32768", "32k"], ["65536", "64k"]])) + `<h3>Assistants</h3>` +
      Object.values(PROVIDERS).filter((p) => BUILT_IN.has(p.key) || AGENTS[p.key]?.custom || installed().includes(p)).map((p) => {
        const have = installed().includes(p), on = !s.disabled.includes(p.key);
        return `<div class="card" data-p="${p.key}"><div class="head"><i style="background:${p.color}"></i><b>${p.label}</b>
          <small>${have ? (p.local ? "On this computer" : "Installed") : "Not installed"}</small><span class="grow"></span>
          ${have ? `<button data-run="${esc(INSTALL[p.key][1])}">${p.local ? "Open terminal" : "Sign in"}</button><button class="switch ${on ? "on" : ""}" data-enable></button>`
                 : `<button data-copy="${esc(INSTALL[p.key][0])}">Copy install ${INSTALL[p.key][0].startsWith("http") ? "link" : "command"}</button>`}</div>
          ${have && on ? `<div class="field"><div><b>Default model</b></div><select data-model><option value="">Default</option></select></div>` : ""}
          ${p.local ? `<div class="field"><div><b>Server address</b></div>${text(p.key as "ollama" | "lmstudio")}</div>` : ""}
          ${AGENTS[p.key]?.custom ? `<div class="row"><code>${esc(s.agents.find((a) => a.key === p.key)?.command ?? "")}</code><span class="grow"></span><button data-unagent="${p.key}">Remove</button></div>` : ""}</div>`;
      }).join("") + moreAgents() + field("Updates", "Looks for newer versions of the tools and of Harnesser.", `<button id="check">Check for updates</button>`);
    if (name === "remote") {
      const info = await invoke<{ on: boolean; url: string; link: string }>("remote_info").catch(() => ({ on: false, url: "", link: "" }));
      html += `<p class="none">Read your chats, send messages and answer "may I?" from a phone or another browser. The work still happens on this computer, so it must be awake with Harnesser open.</p>` +
        field("Who can reach it", "Tailscale is the one to use away from home: it is private and encrypted. On a local network the traffic is not encrypted, so only use it on a network you trust.",
          select("remote", [["off", "Off"], ["tailscale", "My Tailscale devices"], ["lan", "Anyone on this network who has the link"], ["local", "This computer only"]])) +
        `<p class="none" id="remote-status">${info.on ? "" : "Off."}</p>` +
        (info.on ? `<div class="pairing"><div class="qr">${qr(info.link)}</div><div><p>Scan with your phone's camera, or open the link on the other device. Anyone with the link can use your assistants, so don't share it.</p>
          <p><code>${esc(info.url)}</code></p><div class="row"><button data-copy="${esc(info.link)}">Copy link</button><button id="remote-forget">Unpair all devices</button></div></div></div>` : "");
    }
    if (name === "chat") html +=
      field("Name chats automatically", "Claude, Codex, Ollama and LM Studio write a short title after the first reply. It uses a little of your allowance.", toggle("autoName")) +
      field("Enter sends", "Off: ⌘/Ctrl+Enter sends and Enter adds a line.", toggle("enterSends")) +
      field("Show tool calls", "The files read and commands run while answering.", toggle("showTools"));
    if (name === "memory") html += `<div id="memory"></div>`;
    if (name === "rules") {
      const all = Object.values(nodes).filter((n) => n.kind !== "folder");
      html += `<h3>Every chat</h3><textarea data-set="instructions" rows="7" placeholder="e.g. Be concise. Ask before adding dependencies.">${esc(s.instructions)}</textarea>
        <h3>Per section and project</h3><p class="none">Added on top for chats filed there.</p>` +
        (all.filter((n) => n.instructions).map((n) => `<div class="field"><div><b>${esc(n.name)}</b><p>${esc(n.instructions!.slice(0, 160))}</p></div><button data-rule="${n.id}">Edit</button></div>`).join("")) +
        `<div class="row"><select id="node">${all.map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join("")}</select><button id="addrule">Add rules…</button></div>`;
    }
    if (name === "permissions") html +=
      field("Bypass permissions", "Assistants run commands and edit files without asking, and without a sandbox. Off: they may edit files in the chat's folder.", toggle("yolo")) +
      (Object.entries(state.settings.approvals).some(([, r]) => r.length) ? "<h3>Always allowed</h3>" + Object.entries(state.settings.approvals).flatMap(([folder, rules]) =>
        rules.map((r, i) => field(`<code>${esc(r.replace(/^(local|acp):[\w-]+:/, ""))}</code>`, esc(shortPath(folder)), `<button data-revoke="${i}" data-folder="${esc(folder)}">Remove</button>`))).join("")
        : '<p class="none">Nothing is always allowed yet. You can choose that when an assistant asks.</p>');
    if (name === "terminal") html += field("Text size", "Applies to new terminals.", select("termFontSize", [["11", "11"], ["12", "12"], ["13", "13"], ["14", "14"], ["16", "16"]]));
    if (name === "browser") html +=
      field("Search with", "", select("search", [["https://duckduckgo.com/?q=", "DuckDuckGo"], ["https://www.google.com/search?q=", "Google"], ["https://www.bing.com/search?q=", "Bing"], ["https://search.brave.com/search?q=", "Brave"]])) +
      field("Home page", "Opened in a new browser tab.", text("homepage", "https://… or localhost:3000"));
    if (name === "shortcuts") html += `<p class="none">Click a shortcut, then press the new keys. Esc cancels.</p>` +
      Object.entries(ACTIONS).map(([a, [label]]) => field(label, "", `<button class="key" data-key="${a}">${esc(pretty(combo(a)))}</button>`)).join("") +
      `<div class="row"><button id="resetkeys">Reset shortcuts</button></div>`;
    if (name === "projects") {
      const all = Object.values(nodes).filter((n) => n.kind === "project");
      html += all.map((n) => field(esc(n.name), esc(foldersOf(n).map(shortPath).join(", ") || "No folder"), `<button data-project="${n.id}">Project settings</button>`)).join("") +
        `<div class="row"><button class="primary" id="addproject">New project</button></div>`;
    }
    if (name === "source") {
      const status = await trackerStatus();
      html += `<p class="none">Tokens are stored in your system keychain and only sent to the service they belong to.</p>` + SOURCES.map(([k, label, help, inputs]) => {
        const on = status[k];
        const state = on ? (k === "github" ? `Signed in as ${esc(on)}` : `Connected to ${esc(on)}`) : k !== "github" ? "Not connected" : on === "" ? "Not signed in" : "gh is not installed";
        return `<div class="card" data-source="${k}"><div class="head"><b>${label}</b><small>${state}</small><span class="grow"></span>
          ${k === "github" ? (on === "" ? `<button data-run="gh auth login">Sign in</button>` : "") : on && inputs.length ? `<button data-forget-source>Disconnect</button>` : ""}</div>
          <p class="none">${help}</p>${!on && inputs.length ? `<div class="connect">${inputs.map(([f, hint, type]) => `<input type="${type}" data-field="${f}" placeholder="${hint}" spellcheck="false" autocomplete="off">`).join("")}<button class="primary" data-connect-source>Connect</button></div>` : ""}</div>`;
      }).join("");
    }
    if (name === "models") html += `<div id="models"></div>`;
    if (name === "voice") {
      const ready = await invoke<boolean>("voice_ready").catch(() => false);
      html += field("Speech model", "Whisper large-v3-turbo, running on this computer. Your voice is never sent anywhere.", ready ? "<b>Ready</b>" : `<button class="primary" id="getvoice">Download 574 MB</button>`) +
        field("Language", "Automatic works for most people.", select("voiceLang", [["", "Automatic"], ["en", "English"], ["lt", "Lithuanian"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["pl", "Polish"], ["ru", "Russian"], ["uk", "Ukrainian"], ["ja", "Japanese"], ["zh", "Chinese"]])) +
        field("Words to know", "Names and jargon you say often, so they're spelled right.", text("voiceWords", "Harnesser, Tauri, …")) +
        field("Remove ums and uhs", "", toggle("voiceTidy"));
    }
    if (name === "archive") {
      const old = state.chats.filter((c) => c.archived);
      html += old.map((c) => field(esc(c.title), new Date(c.updated).toLocaleDateString(), `<span><button data-restore="${c.id}">Restore</button> <button data-destroy="${c.id}">Delete</button></span>`)).join("")
        || '<p class="none">Nothing archived. Right-click a chat and choose Archive.</p>';
    }
    if (name === "data") html +=
      field("Chats", `${state.chats.filter((c) => c.messages.length).length} saved. Shared folder: ~/.config/aiterm`, `<button id="export">Copy all as JSON</button>`) +
      field("Terminal version", "Bring over chats made in the terminal app.", `<button id="reimport">Import chats</button>`) +
      field("Delete all chats", "Memory and files on disk are kept.", `<button class="warn" id="wipe">Delete…</button>`) + IMPORT_CHATS;
    if (name === "experimental") html += `<p class="none">Newer features that may still change. Turn one off if it gets in your way.</p>` +
      field("Split Threads", "When a chat moves on to another of your projects, carry on in a new thread filed there, starting from where it changed. Checked only when a message names another project, with one short request to the chat's model. Works with Claude, Codex, Ollama and LM Studio.", toggle("splitThreads"));
    if (name === "about") html += field("Harnesser", `Version ${esc(await invoke<string>("app_version").catch(() => ""))}`, `<button id="whatsnew">What's new</button><button id="check">Check for updates</button>`) +
      field("Check automatically", "Looks on GitHub for a newer release.", toggle("autoUpdate")) + field("This computer", `${env.os} ${env.arch}`, "") +
      field("Found", installed().map((p) => p.label).join(", ") || "No assistants", "") + field("Home", shortPath(env.home), "");
    if (tab !== name) return;
    page.innerHTML = html;
    page.scrollTop = 0;
    // neighbouring rows share one card
    let card: HTMLElement | null = null;
    for (const el of [...page.children] as HTMLElement[]) {
      if (!el.classList.contains("field")) { card = null; continue; }
      if (!card) { card = document.createElement("div"); card.className = "setgroup"; el.before(card); }
      card.appendChild(el);
    }
    bind(name);
  };

  const bind = (name: string) => {
    const s = state.settings;
    const on = (sel: string, type: string, fn: (el: any) => void) => page.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener(type, () => fn(el)));
    const box = page.querySelector<HTMLElement>("#models");
    if (box) void models(box, () => ui.browser("https://ollama.com/download"), () => { d.close(); ui.terminal(env.home, "ollama serve"); });
    on("#getvoice", "click", async (el) => {
      el.disabled = true;
      try { await download((done) => (el.textContent = `Downloading… ${Math.round(done * 100)}%`)); show(name); }
      catch (e) { el.textContent = String(e); el.disabled = false; }
    });
    on("[data-toggle]", "click", (el) => { const k = el.dataset.toggle as "yolo"; s[k] = !s[k]; el.classList.toggle("on", s[k]); changed(); });
    on('[data-set="remote"]', "change", async (el) => {
      s.remote = el.value; changed();
      try { await invoke("remote_set", { reach: s.remote }); show(name); }
      catch (e) { s.remote = "off"; changed(); el.value = "off"; page.querySelector("#remote-status")!.textContent = String(e); page.querySelector(".pairing")?.remove(); }
    });
    on("#remote-forget", "click", async () => {
      if (!(await confirmBox("Unpair all devices?", "Every phone and browser will need the new link.", "Unpair"))) return;
      await invoke("remote_forget", { reach: s.remote }).catch(() => {});
      show(name);
    });
    on('[data-set]:not([data-set="remote"])', "change", (el) => {
      const k = el.dataset.set as keyof Settings;
      (s as any)[k] = typeof s[k] === "number" ? +el.value : k === "instructions" ? el.value.slice(0, 8000) : el.value.trim();
      changed();
    });
    on("[data-run]", "click", (el) => { d.close(); ui.terminal(s.home || env.home, el.dataset.run); });
    on("[data-copy]", "click", (el) => { navigator.clipboard.writeText(el.dataset.copy); el.textContent = "Copied"; });
    on("#addagent", "click", async (el) => {
      const label = page.querySelector<HTMLInputElement>("#agentname")!.value.trim().slice(0, 40);
      const command = page.querySelector<HTMLInputElement>("#agentcommand")!.value.trim();
      if (!label || !partsOf(command).length) { el.textContent = "Fill in both"; return; }
      const slug = "x-" + (label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent");
      let key = slug;
      for (let i = 2; s.agents.some((a) => a.key === key); i++) key = `${slug}-${i}`;
      s.agents.push({ key, label, command });
      await lookForAgents();
      changed(); show(name);
    });
    on("[data-unagent]", "click", async (el) => {
      s.agents = s.agents.filter((a) => a.key !== el.dataset.unagent);
      await lookForAgents();
      changed(); show(name);
    });
    on("#agentfind", "input", (el) => {
      const q = el.value.trim().toLowerCase();
      page.querySelectorAll<HTMLElement>("[data-agent]").forEach((row) => { row.hidden = !row.dataset.agent!.includes(q); });
    });
    on("[data-enable]", "click", (el) => {
      const key = el.closest("[data-p]").dataset.p;
      s.disabled = s.disabled.includes(key) ? s.disabled.filter((k) => k !== key) : [...s.disabled, key];
      changed(); show(name);
    });
    const fallback = page.querySelector<HTMLSelectElement>('[data-set="localModel"]');
    if (fallback) void Promise.all([PROVIDERS.ollama, PROVIDERS.lmstudio].map((p) => p.models(s).catch(() => []))).then((lists) => {
      fallback.insertAdjacentHTML("beforeend", lists.flat().map(([v]) => `<option value="${esc(v)}" ${s.localModel === v ? "selected" : ""}>${esc(v)}</option>`).join(""));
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
    on("[data-nav]", "click", (el) => {
      const k = el.dataset.nav;
      s.hideNav = s.hideNav.includes(k) ? s.hideNav.filter((x) => x !== k) : [...s.hideNav, k];
      el.classList.toggle("on", !s.hideNav.includes(k));
      changed();
    });
    on("[data-project]", "click", (el) => { d.close(); projectDialog(nodes[el.dataset.project]); });
    on("#addproject", "click", () => { d.close(); projectDialog(); });
    on("[data-connect-source]", "click", async (el) => {
      const card = el.closest("[data-source]") as HTMLElement;
      const get = (f: string) => card.querySelector<HTMLInputElement>(`[data-field="${f}"]`)?.value.trim() ?? "";
      try { await invoke("tracker_save", { kind: card.dataset.source, host: get("host"), email: get("email"), token: get("token") }); show(name); }
      catch (e) { card.querySelector("small")!.textContent = String(e); }
    });
    on("[data-forget-source]", "click", async (el) => { await invoke("tracker_forget", { kind: el.closest("[data-source]").dataset.source }).catch(() => {}); show(name); });
    on("[data-revoke]", "click", (el) => { s.approvals[el.dataset.folder].splice(+el.dataset.revoke, 1); changed(); show(name); });
    on("[data-restore]", "click", (el) => { const c = state.chats.find((c) => c.id === el.dataset.restore); if (c) c.archived = false; changed(); show(name); });
    on("[data-destroy]", "click", async (el) => {
      if (!(await confirmBox("Delete this chat?", "This can't be undone."))) return;
      state.chats = state.chats.filter((c) => c.id !== el.dataset.destroy);
      changed(); show(name);
    });
    on("#setup", "click", () => { d.close(); dispatchEvent(new Event("setup")); });
    const choosePicture = () => page.querySelector<HTMLInputElement>("#picture")!.click();
    on("[data-bg]", "click", (el) => {
      if (el.dataset.bg === "image" && !hasPicture()) return choosePicture();
      s.bg = el.dataset.bg; changed(); show(name);
    });
    on("#repick", "click", choosePicture);
    on("#editlayout", "click", () => { d.close(); editLayout(); });
    on("#picture", "change", async (el) => {
      if (!el.files?.[0]) return;
      try { await setPicture(el.files[0]); s.bg = "image"; changed(); show(name); }
      catch (err) { el.insertAdjacentHTML("afterend", `<p class="none">${esc(err instanceof Error ? err.message : "That file could not be read.")}</p>`); }
    });
    on("[data-range]", "input", (el) => { (s as any)[el.dataset.range] = +el.value; changed(); });
    on("#whatsnew", "click", () => showWhatsNew());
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
    if (name === "data") bindImportChats(page);
    if (name === "memory") void memoryView(page.querySelector("#memory")!, IMPORT, bindImport);
  };

  const editRule = async (id: string) => {
    const n = nodes[id];
    if (!n) return;
    const v = await ask(`Rules for ${n.name}`, n.instructions ?? "", true);
    if (v !== null) { await editNodes((all) => { if (all[id]) all[id].instructions = v.slice(0, 8000); }); show("rules"); }
  };

  const IMPORT = `<h3>Import from another assistant</h3><p class="none">Copy the prompt, paste it into ChatGPT, Claude or Gemini, then paste the reply below. You choose what's kept.</p>
    <div class="row"><button id="copy">Copy prompt</button><button id="scan">Scan this computer</button></div>
    <textarea id="paste" rows="4" placeholder="Paste the reply here, one fact per line"></textarea>
    <div class="row"><button id="review">Review</button></div><div class="found"></div>`;
  const bindImport = () => {
    const q = <T extends HTMLElement = HTMLElement>(s: string) => page.querySelector<T>(s)!;
    q("#copy").addEventListener("click", () => { navigator.clipboard.writeText(PASTE_PROMPT); q("#copy").textContent = "Copied"; });
    const review = async (lines: { text: string; from: string }[]) => reviewImport(q(".found"), lines, await facts(), () => show("memory"));
    q("#review").addEventListener("click", () => review(q<HTMLTextAreaElement>("#paste").value.split("\n").map((t) => ({ text: t, from: "pasted" }))));
    q("#scan").addEventListener("click", async () => {
      const files = await invoke<{ source: string; text: string }[]>("import_scan");
      review(files.flatMap((f) => f.text.replace(/^---[\s\S]*?\n---/, "").split("\n").map((t) => ({ text: t, from: f.source }))));
    });
  };

  show(tab);
}
