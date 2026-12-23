// Our own context menus, dropdowns and dialogs. Anything with class "overlay" hides the native browser webviews.
import { I } from "./icons";
import { esc } from "./md";

export type Item =
  | { label: string; run?: () => void; hint?: string; danger?: boolean; level?: string; checked?: boolean; disabled?: boolean; sub?: Item[] }
  | "-";

export const overlaysChanged = () => dispatchEvent(new Event("overlays"));
const menus: HTMLElement[] = [];

export function closeMenus(from = 0) {
  menus.splice(from).forEach((m) => m.remove());
  overlaysChanged();
}

export function openMenu(x: number, y: number, items: Item[], level = 0) {
  closeMenus(level);
  if (!items.length) return;
  const el = document.createElement("div");
  el.className = "menu overlay";
  el.innerHTML = items.map((it, i) => it === "-" ? "<hr>" :
    `<button data-i="${i}" class="${it.danger ? "danger" : ""}" ${it.disabled ? "disabled" : ""}>
      <span class="tick">${it.checked ? "✓" : ""}</span><span class="label" data-level="${it.level ?? ""}">${esc(it.label)}</span>
      ${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ""}${it.sub ? I.chevron : ""}</button>`).join("");
  document.body.appendChild(el);
  menus.push(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + "px";
  el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + "px";
  el.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    const it = items[+b.dataset.i!] as Exclude<Item, "-">;
    const open = () => { const q = b.getBoundingClientRect(); openMenu(q.right - 2, q.top - 5, it.sub!, level + 1); };
    b.addEventListener("mouseenter", () => (it.sub ? open() : closeMenus(level + 1)));
    b.addEventListener("click", () => {
      if (it.sub) return open();
      closeMenus();
      it.run?.();
    });
  });
  overlaysChanged();
}

export const menuAt = (anchor: Element, items: Item[]) => {
  const r = anchor.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, items);
};

addEventListener("mousedown", (e) => { if (menus.length && !(e.target as HTMLElement).closest(".menu")) closeMenus(); }, true);
addEventListener("blur", () => closeMenus());

/** Elements with their own right-click menu register it here. */
export const contexts = new WeakMap<Element, (target: HTMLElement) => Item[]>();

export function dialog(html: string, cls = ""): { el: HTMLElement; close(): void } {
  const back = document.createElement("div");
  back.className = "modal overlay";
  back.innerHTML = `<div class="dialog ${cls}">${html}</div>`;
  document.body.appendChild(back);
  const close = () => { back.remove(); removeEventListener("keydown", key, true); overlaysChanged(); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && back === document.body.querySelector(".modal:last-of-type")) { e.stopPropagation(); close(); }
  };
  addEventListener("keydown", key, true);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  overlaysChanged();
  return { el: back.firstElementChild as HTMLElement, close };
}

/** A one-field dialog. Resolves with null when cancelled. */
export function ask(title: string, value = "", multiline = false, placeholder = ""): Promise<string | null> {
  return new Promise((resolve) => {
    const d = dialog(`<h3>${esc(title)}</h3>${multiline ? `<textarea rows="9"></textarea>` : `<input spellcheck="false">`}
      <div class="row end"><button data-x>Cancel</button><button class="primary" data-ok>Save</button></div>`, "small");
    const f = d.el.querySelector<HTMLInputElement>("input, textarea")!;
    f.value = value;
    f.placeholder = placeholder;
    let done = false;
    const end = (v: string | null) => { if (!done) { done = true; observer.disconnect(); d.close(); resolve(v); } };
    const observer = new MutationObserver(() => { if (!d.el.isConnected) end(null); });
    observer.observe(document.body, { childList: true });
    f.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter" && !multiline) end(f.value.trim()); });
    d.el.querySelector("[data-ok]")!.addEventListener("click", () => end(f.value.trim()));
    d.el.querySelector("[data-x]")!.addEventListener("click", () => end(null));
    f.focus();
    f.select();
  });
}

export function confirmBox(title: string, detail: string, action = "Delete"): Promise<boolean> {
  return new Promise((resolve) => {
    const d = dialog(`<h3>${esc(title)}</h3><p class="none">${esc(detail)}</p>
      <div class="row end"><button data-x>Cancel</button><button class="primary danger" data-ok>${esc(action)}</button></div>`, "small");
    let answer = false;
    const observer = new MutationObserver(() => { if (!d.el.isConnected) { observer.disconnect(); resolve(answer); } });
    observer.observe(document.body, { childList: true });
    d.el.querySelector("[data-ok]")!.addEventListener("click", () => { answer = true; d.close(); });
    d.el.querySelector("[data-x]")!.addEventListener("click", d.close);
  });
}
