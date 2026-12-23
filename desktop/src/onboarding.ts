// First run: assistants, a first project, the look, and what to remember. Every step can be skipped.
import { invoke } from "./api";
import { buddy, walker } from "./buddies";
import { I } from "./icons";
import { esc } from "./md";
import { applyLook, INSTALL, reviewImport } from "./prefs";
import { PROVIDERS } from "./providers";
import { addNode, env, facts, installed, newChat, nodes, save, shortPath, state, ui, usable } from "./state";

const STEPS = ["welcome", "assistants", "project", "look", "memory"] as const;

/** Signed in, signed out, or null for tools that can't be asked. */
async function signedIn(key: string): Promise<boolean | null> {
  try {
    if (key === "claude") return !!JSON.parse(await invoke<string>("proc_capture", { bin: "claude", args: ["auth", "status"] })).loggedIn;
    if (key === "codex") { await invoke("proc_capture", { bin: "codex", args: ["login", "status"] }); return true; }
  } catch { return false; }
  return null;
}

const choice = (name: string, value: string, label: string, help = "") =>
  `<button class="choice ${String((state.settings as any)[name]) === value ? "on" : ""}" data-pick="${name}" data-value="${value}"><b>${label}</b>${help ? `<span>${help}</span>` : ""}</button>`;

export function onboarding() {
  document.querySelector(".onboard")?.remove();
  document.querySelector(".resume")?.remove();
  const el = document.createElement("div");
  el.className = "onboard overlay";
  el.innerHTML = `<div class="drag" data-tauri-drag-region></div><div class="sheet">${walker(state.settings.provider)}<div class="page"></div>
    <footer><button data-nav="skip">Skip setup</button><span class="dots"></span><button data-nav="back">Back</button><button class="primary" data-nav="next"></button></footer></div>`;
  document.body.appendChild(el);
  const page = el.querySelector<HTMLElement>(".page")!;
  let step = 0, added = "";

  const finish = () => {
    state.settings.onboarded = true;
    save();
    el.remove();
    document.querySelector(".resume")?.remove();
    if (added) ui.show(newChat(added));
    ui.refresh();
  };

  /** Step aside so a sign-in terminal can be used, leaving a way back. */
  const away = (command: string) => {
    el.hidden = true;
    ui.terminal(env.home, command);
    const back = document.createElement("button");
    back.className = "resume primary";
    back.textContent = "Back to setup";
    back.onclick = () => { back.remove(); el.hidden = false; assistants(); };
    document.body.appendChild(back);
  };

  const assistants = async () => {
    const all = Object.values(PROVIDERS);
    page.innerHTML = `<h1>Your assistants</h1><p>Harnesser runs the tools already on this computer, each with its own sign-in. No API keys.</p>
      <div class="rows-list">${all.map((p) => {
        const have = installed().includes(p);
        return `<div class="who ${have ? "" : "missing"}" data-p="${p.key}">${buddy(p.key)}<b>${p.label}</b><small>${have ? (p.local ? "On this computer" : "Checking…") : "Not installed"}</small>
          ${have ? (p.local ? "" : `<button data-signin="${esc(INSTALL[p.key][1])}">Sign in</button>`) : `<button data-copy="${esc(INSTALL[p.key][0])}">Copy install ${INSTALL[p.key][0].startsWith("http") ? "link" : "command"}</button>`}</div>`;
      }).join("")}</div>`;
    for (const p of installed().filter((x) => !x.local)) {
      signedIn(p.key).then((ok) => {
        const row = page.querySelector(`.who[data-p="${p.key}"]`);
        if (!row) return;
        row.querySelector("small")!.textContent = ok === null ? "Installed" : ok ? "Signed in" : "Not signed in";
        row.querySelector("small")!.classList.toggle("good", ok === true);
        if (ok) row.querySelector("button")?.remove();
      });
    }
  };

  const project = () => {
    const mine = Object.values(nodes).filter((n) => n.kind === "project");
    page.innerHTML = `<h1>Add a project</h1><p>A project is a folder on this computer. Its chats run there and are filed together.</p>
      <label>Folder<input id="ob-path" placeholder="~/Projects/my-app" spellcheck="false"></label>
      <label>Name<input id="ob-name" placeholder="Taken from the folder" spellcheck="false"></label>
      <div class="line"><button class="choice" id="ob-add"><b>Add project</b></button><small></small></div>
      ${mine.length ? `<p class="none">${mine.length} project${mine.length > 1 ? "s" : ""} already set up.</p>` : ""}`;
    const path = page.querySelector<HTMLInputElement>("#ob-path")!, name = page.querySelector<HTMLInputElement>("#ob-name")!;
    const say = (t: string) => (page.querySelector(".line small")!.textContent = t);
    const add = async () => {
      const full = path.value.trim().replace(/^~(?=$|[/\\])/, env.home).replace(/(?<=.)[/\\]+$/, "");
      if (!full) return say("Type a folder first.");
      try { await invoke("fs_list", { path: full }); } catch { return say("That folder doesn't exist."); }
      const title = name.value.trim() || full.split(/[/\\]/).pop()!;
      added = await addNode("project", title, null, full);
      path.value = name.value = "";
      say(`Added ${title} (${shortPath(full)})`);
      ui.refresh();
    };
    page.querySelector("#ob-add")!.addEventListener("click", add);
    [path, name].forEach((f) => f.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") add(); }));
    path.focus();
  };

  const look = () => {
    page.innerHTML = `<h1>Make it yours</h1>
      <h3>Theme</h3><div class="choices">${choice("theme", "system", "Match system")}${choice("theme", "dark", "Dark")}${choice("theme", "light", "Light")}</div>
      <h3>Start in</h3><div class="choices">${choice("mode", "code", "Code", "Projects and folders")}${choice("mode", "chat", "Chat", "A plain list")}</div>
      <h3>What may assistants do?</h3><div class="choices">${choice("yolo", "false", "Ask first", "Edit files in the chat's folder")}${choice("yolo", "true", "Bypass permissions", "Run anything without asking")}</div>`;
  };

  const memory = async () => {
    const have = (await facts()).length;
    page.innerHTML = `<h1>Don't explain yourself twice</h1><p>Facts saved here are sent to every assistant you use. ${have ? `${have} saved so far.` : "Nothing saved yet."}</p>
      <div class="choices"><button class="choice" id="ob-scan"><b>Look on this computer</b><span>Claude Code, Codex, Gemini and Qwen notes</span></button></div>
      <div class="found"></div><p class="none">You choose what's kept. Preferences → Memory can also import from ChatGPT by pasting.</p>`;
    page.querySelector("#ob-scan")!.addEventListener("click", async () => {
      const files = await invoke<{ source: string; text: string }[]>("import_scan");
      reviewImport(page.querySelector<HTMLElement>(".found")!,
        files.flatMap((f) => f.text.replace(/^---[\s\S]*?\n---/, "").split("\n").map((t) => ({ text: t, from: f.source }))), await facts(), memory);
    });
  };

  const show = () => {
    const name = STEPS[step];
    el.dataset.step = name;
    el.querySelector(".dots")!.innerHTML = STEPS.map((_, i) => `<i class="${i === step ? "on" : ""}"></i>`).join("");
    el.querySelector<HTMLElement>('[data-nav="back"]')!.hidden = !step;
    el.querySelector('[data-nav="next"]')!.textContent = step === 0 ? "Get started" : step === STEPS.length - 1 ? "Finish" : "Continue";
    page.scrollTop = 0;
    if (name === "welcome") page.innerHTML = `<div class="mark"><img src="/mark.png" alt=""></div><h1>Welcome to Harnesser</h1>
      <p>One home for the coding assistants you already use${usable().length ? `, starting with ${usable().slice(0, 3).map((p) => p.label).join(", ")}` : ""}.</p>
      <ul><li>${I.plus}<span>Chats filed by project, each in its own folder</span></li><li>${I.folder}<span>A terminal, browser, files and changes beside the chat</span></li><li>${I.shield}<span>Your own sign-ins, and you decide what they may do</span></li></ul>`;
    if (name === "assistants") assistants();
    if (name === "project") project();
    if (name === "look") look();
    if (name === "memory") memory();
  };

  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b) return;
    const { nav, signin, copy, pick, value } = b.dataset;
    if (nav === "skip" || (nav === "next" && step === STEPS.length - 1)) return finish();
    if (nav) { step += nav === "next" ? 1 : -1; show(); }
    if (signin) away(signin);
    if (copy) { navigator.clipboard.writeText(copy); b.textContent = "Copied"; }
    if (pick) {
      (state.settings as any)[pick] = pick === "yolo" ? value === "true" : value;
      save(); applyLook(); look(); ui.refresh();
    }
  });
  show();
}
