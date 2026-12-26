// ⌘P: one box that finds any chat, by its name or by something said in it, and runs any command.
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { Chat, shortPath, state, ui } from "./state";

export type Command = { label: string; hint: string; run(): void };
type Row = { label: string; small: string; hint: string; icon: string; run(): void };

/** The words around the first match, so you can tell which chat it was. */
function snippet(chat: Chat, q: string): string {
  for (const m of chat.messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const at = m.text.toLowerCase().indexOf(q);
    if (at >= 0) return m.text.slice(Math.max(0, at - 30), at + 70).replace(/\s+/g, " ");
  }
  return "";
}

export function palette(commands: Command[]) {
  if (document.querySelector(".palette")) return;
  const d = dialog(`<input placeholder="Search chats and commands" spellcheck="false"><div class="found"></div>`, "palette");
  const input = d.el.querySelector("input")!, list = d.el.querySelector<HTMLElement>(".found")!;
  let rows: Row[] = [], at = 0;

  const find = () => {
    const q = input.value.trim().toLowerCase();
    const chats = state.chats.filter((c) => c.messages.length).sort((a, b) => b.updated - a.updated).flatMap((c): Row[] => {
      const named = c.title.toLowerCase().includes(q), said = q.length > 1 && !named ? snippet(c, q) : "";
      return named || said ? [{ label: c.title, small: said || shortPath(c.kind === "code" ? c.cwd : ""), hint: c.archived ? "Archived" : "",
        icon: c.kind === "code" ? I.code : I.chat, run: () => { c.archived = false; state.settings.mode = c.kind; ui.show(c); } }] : [];
    });
    const does = commands.filter((c) => c.label.toLowerCase().includes(q)).map((c): Row => ({ ...c, small: "", icon: I.forward }));
    // with nothing typed: the latest chats, then everything you can do
    rows = q ? [...does, ...chats].slice(0, 40) : [...chats.slice(0, 6), ...does];
    at = 0;
    draw();
  };
  const draw = () => {
    list.innerHTML = rows.map((r, i) => `<button data-i="${i}" class="${i === at ? "on" : ""}">${r.icon}<span><b>${esc(r.label)}</b>${r.small ? `<small>${esc(r.small)}</small>` : ""}</span><kbd>${esc(r.hint)}</kbd></button>`).join("")
      || '<p class="none">Nothing matches.</p>';
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  };
  const pick = (i: number) => { const r = rows[i]; if (r) { d.close(); r.run(); } };

  input.addEventListener("input", find);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % Math.max(1, rows.length); draw(); }
    if (e.key === "Enter") { e.preventDefault(); pick(at); }
  });
  list.addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("[data-i]"); if (b) pick(+b.dataset.i!); });
  find();
  input.focus();
}
