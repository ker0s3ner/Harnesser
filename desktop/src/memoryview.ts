// Settings → Memory: what is remembered, as topics you can open, edit and delete.
import { I } from "./icons";
import { esc } from "./md";
import { confirmBox } from "./menu";
import { loadTopics, saveTopics, syncNotes, updateMemory } from "./memory";
import { nodes, save, state } from "./state";
import { SECRET, Topic } from "./topics";

const row = (title: string, help: string, key: "memory" | "memoryGenerate" | "memoryNotes") =>
  `<div class="field"><div><b>${title}</b><p>${help}</p></div><button class="switch ${state.settings[key] ? "on" : ""}" data-mem="${key}"></button></div>`;
const where = (t: Topic) => (t.project ? nodes[t.project]?.name ?? "Removed project" : "");

/** Draws into `box`. `extra` is the import section, which the caller owns and re-binds on every draw. */
export async function memoryView(box: HTMLElement, extra: string, bindExtra: () => void) {
  let open: Topic | null = null, editing = false, status = "";

  const draw = async () => {
    const topics = await loadTopics();
    const at = open ? topics.findIndex((t) => t.title === open!.title && t.project === open!.project) : -1;
    if (at < 0) open = null;
    if (open) {
      const t = topics[at];
      box.innerHTML = `<div class="memhead"><button class="icon" data-back title="All topics">${I.back}</button><h3>${esc(t.title)}</h3>${where(t) ? `<i class="token">${esc(where(t))}</i>` : ""}<span class="grow"></span>
          ${editing ? "" : `<button class="icon" data-edit title="Edit">${I.edit}</button><button data-delete>Delete</button>`}</div>` +
        (editing ? `<input data-title value="${esc(t.title)}" placeholder="Topic"><textarea data-facts rows="12">${esc(t.facts.join("\n"))}</textarea>
            <div class="row end"><button data-cancel>Cancel</button><button class="primary" data-save>Save</button></div>`
          : `<ul class="memfacts">${t.facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`);
    } else {
      box.innerHTML = `<div class="setgroup">${row("Use memory in chats", "Every assistant is told these at the start of a conversation. Off pauses memory and keeps it.", "memory")}
          ${row("Generate memory from chats", "After a reply, a model notes what is worth keeping. This uses a little of your allowance.", "memoryGenerate")}
          ${row("Learn from other assistants", "Picks up what Claude Code, Codex and others save on this computer, including their instruction files. The model that reads them may be from another company.", "memoryNotes")}</div>
        <h3>Topics</h3>
        <div class="topics">${topics.map((t, i) => `<button data-topic="${i}"><span><b>${esc(t.title)}</b>${where(t) ? `<i class="token">${esc(where(t))}</i>` : ""}<small>${esc(t.facts[0])}</small></span>${I.chevron}</button>`).join("")
          || '<p class="none">Nothing remembered yet.</p>'}</div>
        <div class="memtell"><input data-tell placeholder="Tell Harnesser what to remember or forget" spellcheck="false"><button class="icon" data-send title="Send">${I.send}</button></div>
        <p class="none" data-status>${esc(status)}</p>${extra}
        ${topics.length ? '<div class="row"><button class="warn" data-reset>Reset memory…</button></div>' : ""}`;
      bindExtra();
    }
    const q = <T extends HTMLElement = HTMLInputElement>(s: string) => box.querySelector<T>(s);
    box.querySelectorAll<HTMLElement>("[data-mem]").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.mem as "memory";
      state.settings[k] = !state.settings[k];
      b.classList.toggle("on", state.settings[k]);
      save();
      void syncNotes();
    }));
    box.querySelectorAll<HTMLElement>("[data-topic]").forEach((b) => b.addEventListener("click", () => { open = topics[+b.dataset.topic!]; editing = false; draw(); }));
    q("[data-back]")?.addEventListener("click", () => { open = null; draw(); });
    q("[data-edit]")?.addEventListener("click", () => { editing = true; draw(); });
    q("[data-cancel]")?.addEventListener("click", () => { editing = false; draw(); });
    q("[data-save]")?.addEventListener("click", async () => {
      const t = topics[at];
      t.title = q("[data-title]")!.value.replace(/[\n#@]/g, "").trim() || t.title;
      t.facts = q("[data-facts]")!.value.split("\n").map((f) => f.replace(/^\s*[-*•]\s*/, "").trim()).filter((f) => f && !SECRET.test(f));
      await saveTopics(topics);
      open = t;
      editing = false;
      draw();
    });
    q("[data-delete]")?.addEventListener("click", async () => {
      if (!(await confirmBox(`Delete “${topics[at].title}”?`, "Assistants will no longer be told this."))) return;
      topics.splice(at, 1);
      await saveTopics(topics);
      open = null;
      draw();
    });
    const tell = async () => {
      const said = q("[data-tell]")!.value.trim();
      if (!said) return;
      q("[data-tell]")!.disabled = true;
      q<HTMLElement>("[data-status]")!.textContent = "Updating memory…";
      try { status = (await updateMemory(`Instruction from the user: ${said}`)) ? "Memory updated." : "Nothing needed changing."; }
      catch (e) { status = String(e); }
      if (box.isConnected) draw();
    };
    q("[data-send]")?.addEventListener("click", tell);
    q("[data-tell]")?.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") tell(); });
    q("[data-reset]")?.addEventListener("click", async () => {
      if (!(await confirmBox("Reset memory?", "Every topic is permanently deleted, including project ones.", "Reset memory"))) return;
      await saveTopics([]);
      status = "";
      draw();
    });
  };
  await draw();
}
