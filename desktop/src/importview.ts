// Settings → Data: bringing chats over. Nothing is added until it has been listed and ticked.
import { invoke } from "./api";
import { fromFile, fromLog, Imported } from "./importer";
import { esc } from "./md";
import { Chat, env, save, state, ui, usable } from "./state";

const HOME: Record<string, string> = { ChatGPT: "codex", Codex: "codex", Claude: "claude", "Claude Code": "claude", Gemini: "gemini", Other: "claude" };

/** Already here: imported before, or a session Harnesser started itself. */
const have = () => new Set(state.chats.flatMap((c) => [c.id, ...Object.values(c.sessions)]));

function toChat(c: Imported): Chat {
  const own = HOME[c.source], keys = usable().map((p) => p.key);
  const provider = keys.includes(own) ? own : keys.includes(state.settings.provider) ? state.settings.provider : keys[0] ?? own;
  return {
    kind: c.session ? "code" : "chat", id: c.id, title: c.title, named: "user", provider, model: "", effort: "",
    cwd: c.cwd || env.scratch, node: "", updated: c.updated,
    // a log's own tool can carry on exactly where it stopped
    sessions: c.session ? { [own]: c.session } : {},
    messages: c.messages.map((m) => ({ ...m, ...(m.role === "assistant" ? { provider: own } : {}) })),
  };
}

export const IMPORT_CHATS = `<h3>Bring chats over</h3>
  <p class="none">ChatGPT and Claude: ask for a data export in their settings, then choose the zip they send you. Gemini: a Google Takeout of My Activity, in JSON.</p>
  <div class="row"><button class="primary" data-pick>Choose export file…</button><button data-logs>Find Claude Code and Codex chats</button></div>
  <input type="file" accept=".zip,.json" hidden data-file><div class="imports"></div>`;

export function bindImportChats(page: HTMLElement) {
  const q = <T extends HTMLElement = HTMLElement>(s: string) => page.querySelector<T>(s)!;
  const into = q(".imports"), file = q<HTMLInputElement>("[data-file]");
  const say = (text: string) => (into.innerHTML = `<p class="none">${esc(text)}</p>`);

  const offer = (found: Imported[]) => {
    const known = have();
    const fresh = [...new Map(found.map((c) => [c.id, c])).values()].filter((c) => !known.has(c.id) && !(c.session && known.has(c.session)))
      .sort((a, b) => b.updated - a.updated);
    if (!fresh.length) return say(found.length ? "All of these are already here." : "No chats found.");
    into.innerHTML = `<div class="getbar"><input placeholder="Filter ${fresh.length} chats" spellcheck="false" data-filter><button data-all>Select none</button></div>
      <div class="picklist">${fresh.map((c, i) => `<label class="check"><input type="checkbox" checked value="${i}"><span>${esc(c.title)} <small>${c.source} · ${new Date(c.updated).toLocaleDateString()} · ${c.messages.length} ${c.messages.length === 1 ? "message" : "messages"}</small></span></label>`).join("")}</div>
      <button class="primary" data-add></button>`;
    const boxes = [...into.querySelectorAll<HTMLInputElement>(".picklist input")];
    const add = q<HTMLButtonElement>("[data-add]"), all = q("[data-all]");
    const count = () => {
      const n = boxes.filter((b) => b.checked).length;
      add.textContent = `Import ${n} ${n === 1 ? "chat" : "chats"}`;
      add.disabled = !n;
      all.textContent = n ? "Select none" : "Select all";
    };
    count();
    into.querySelector(".picklist")!.addEventListener("change", count);
    all.addEventListener("click", () => { const on = !boxes.some((b) => b.checked); boxes.forEach((b) => (b.checked = on)); count(); });
    q<HTMLInputElement>("[data-filter]").addEventListener("input", (e) => {
      const text = (e.target as HTMLInputElement).value.toLowerCase();
      for (const b of boxes) b.parentElement!.hidden = !fresh[+b.value].title.toLowerCase().includes(text);
    });
    add.addEventListener("click", () => {
      const chosen = boxes.filter((b) => b.checked).map((b) => toChat(fresh[+b.value]));
      state.chats.push(...chosen);
      state.chats.sort((a, b) => b.updated - a.updated);
      save();
      ui.refresh();
      say(`Imported ${chosen.length} ${chosen.length === 1 ? "chat" : "chats"}.`);
    });
  };

  q("[data-pick]").addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const chosen = file.files?.[0];
    file.value = "";
    if (!chosen) return;
    say("Reading…");
    try { offer(await fromFile(chosen)); } catch (e) { say(e instanceof Error ? e.message : String(e)); }
  });
  q("[data-logs]").addEventListener("click", async () => {
    say("Looking…");
    try {
      const list = await invoke<{ source: "Claude Code" | "Codex"; path: string }[]>("log_list");
      const found: Imported[] = [];
      for (const [i, l] of list.entries()) {
        if (!into.isConnected) return;
        if (i % 10 === 0) say(`Reading ${i + 1} of ${list.length}…`);
        const made = fromLog(l.source, await invoke<string>("log_read", { path: l.path }).catch(() => ""));
        if (made) found.push(made);
      }
      offer(found);
    } catch (e) { say(String(e)); }
  });
}
