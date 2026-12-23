// Notices when a spent plan comes back: says so, and sends what was waiting for it.
import { invoke } from "./api";
import { drain, redraw } from "./chat";
import { waiting } from "./queue";
import { PROVIDERS } from "./providers";
import { chatById, installed, state, ui } from "./state";
import { exhausted, refreshUsage } from "./usage";

const spent = new Set<string>();

export function checkResets() {
  for (const p of installed()) {
    if (exhausted(p.key)) { spent.add(p.key); continue; }
    if (spent.delete(p.key)) {
      const title = `${PROVIDERS[p.key].label} limits have reset`;
      if (state.settings.resetNotice) {
        if (!document.hasFocus()) invoke("notify", { title, body: "You can carry on." });
        else {
          const note = document.createElement("button");
          note.className = "toast";
          note.textContent = title;
          note.addEventListener("click", () => note.remove());
          document.body.appendChild(note);
          setTimeout(() => note.remove(), 6000);
        }
      }
      redraw();
      ui.refresh();
    }
    for (const [id, key] of waiting) {
      if (key !== p.key) continue;
      const chat = chatById(id);
      if (chat) drain(chat);
      else waiting.delete(id);
    }
  }
}

export function watchResets() {
  let ticks = 0;
  checkResets();
  setInterval(async () => {
    // Codex can be reset from elsewhere, so ask again now and then while it is spent
    if (++ticks % 5 === 0 && spent.has("codex")) await refreshUsage();
    checkResets();
  }, 60_000);
}
