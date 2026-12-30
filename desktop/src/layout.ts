// Edit layout: the real window stays on screen and each piece of it gets a box to drag and resize, like
// a game's HUD editor. Dragging anywhere else moves the background picture.
import { overlaysChanged } from "./menu";
import { applyLook } from "./prefs";
import { save, state, Settings } from "./state";

const KEYS = ["sideRight", "sideWidth", "sidebar", "colWidth", "colAt", "boxLift", "startY", "sunX", "sunY", "sunSize", "sunOff",
  "bgFit", "bgZoom", "bgX", "bgY", "bgDim", "bgBlur"] as const satisfies readonly (keyof Settings)[];
const STANDARD = { sideRight: false, sideWidth: 264, sidebar: true, colWidth: 720, colAt: 50, boxLift: 0, startY: 0, sunX: 0, sunY: 0,
  sunSize: 88, sunOff: false, bgFit: "fill", bgZoom: 100, bgX: 50, bgY: 50, bgDim: 65, bgBlur: 0 };

const clamp = (v: number, low: number, high: number) => Math.round(Math.max(low, Math.min(high, v)));
const snap = (v: number, to: number, within: number) => (Math.abs(v - to) <= within ? to : v);
const visible = (el: Element | null) => (el && el.getClientRects().length ? el.getBoundingClientRect() : null);

export function editLayout() {
  if (document.getElementById("layout-edit")) return;
  const s = state.settings;
  const before = Object.fromEntries(KEYS.map((k) => [k, s[k]]));
  const el = document.createElement("div");
  el.id = "layout-edit";
  el.className = "modal-layout";
  el.innerHTML = `<i class="guide v" hidden></i><i class="guide h" hidden></i><div class="boxes"></div>
    <div class="bar"><p>Drag a box to move it and its handles to resize it. Drag anywhere else to move the background, and scroll to zoom it. This panel can be dragged out of the way.</p>
      <span class="bg"><button data-fit="fill">Fill window</button> <button data-fit="fit">Whole picture</button></span>
      <label class="bg">Zoom<input type="range" data-k="bgZoom" min="20" max="300"></label>
      <label class="any">Fade<input type="range" data-k="bgDim" min="0" max="95"></label>
      <label class="any">Blur<input type="range" data-k="bgBlur" min="0" max="30"></label>
      <button data-flip="sidebar">Sidebar</button><button data-flip="sunOff">Sun</button>
      <button data-reset>Reset</button><button data-cancel>Cancel</button><button class="primary" data-done>Done</button></div>`;
  document.body.append(el);
  overlaysChanged();
  const boxes = el.querySelector<HTMLElement>(".boxes")!;
  const hasPicture = () => document.body.classList.contains("bg-picture");

  // ---- what can be moved
  type Drag = (dx: number, dy: number, handle: string) => void;
  type Piece = { name: string; rect: () => DOMRect | null; handles: string[]; start: () => Drag };
  const fresh = () => !!document.querySelector("#conversation .chat.fresh");
  const column = () => document.querySelector<HTMLElement>(fresh() ? "#conversation .hero" : "#conversation .log");
  /** Sideways movement and width of the chat column, shared by the boxes that show it. */
  const sideways = () => {
    const room = () => Math.max(1, column()!.clientWidth - s.colWidth), at = s.colAt, width = s.colWidth, space = room();
    return (dx: number, handle: string) => {
      if (handle) {
        // the column grows from the edge being held, the other edge staying as still as the room allows
        s.colWidth = clamp(width + (handle === "e" ? dx : -dx), 420, Math.max(420, column()!.clientWidth));
      } else s.colAt = snap(clamp(at + (dx / space) * 100, 0, 100), 50, 3);
    };
  };
  const union = (...parts: (DOMRect | null)[]) => {
    const r = parts.filter(Boolean) as DOMRect[];
    if (!r.length) return null;
    const x = Math.min(...r.map((p) => p.left)), y = Math.min(...r.map((p) => p.top));
    return new DOMRect(x, y, Math.max(...r.map((p) => p.right)) - x, Math.max(...r.map((p) => p.bottom)) - y);
  };
  const pieces: Piece[] = [
    { name: "Sidebar", handles: [], rect: () => visible(document.getElementById("sidebar")), start: () => {
      const width = s.sideWidth, right = s.sideRight;
      return (dx, _dy, handle) => {
        if (handle) s.sideWidth = clamp(width + (right ? -dx : dx), 200, 460);
        else s.sideRight = right ? dx > -innerWidth / 3 : dx > innerWidth / 3;
      };
    } },
    { name: "Messages", handles: ["w", "e"], rect: () => {
      const log = fresh() ? null : visible(document.querySelector("#conversation .log"));
      if (!log) return null;
      const width = Math.min(s.colWidth, log.width);
      return new DOMRect(log.left + (log.width - width) * (s.colAt / 100), log.top, width, log.height);
    }, start: () => { const move = sideways(); return (dx, _dy, handle) => move(dx, handle); } },
    { name: "Message box", handles: ["w", "e"], rect: () => (fresh() ? null : visible(document.querySelector("#conversation .composer"))), start: () => {
      const move = sideways(), lift = s.boxLift;
      return (dx, dy, handle) => { move(dx, handle); if (!handle) s.boxLift = snap(clamp(lift - dy, 0, innerHeight * 0.6), 0, 8); };
    } },
    { name: "Greeting and message box", handles: ["w", "e"], rect: () => (fresh() ? union(visible(document.querySelector("#conversation .hero")), visible(document.querySelector("#conversation .dock"))) : null), start: () => {
      const move = sideways(), y = s.startY;
      return (dx, dy, handle) => { move(dx, handle); if (!handle) s.startY = snap(clamp(y + (dy / innerHeight) * 100, -30, 30), 0, 1); };
    } },
    { name: "Sun", handles: ["se"], rect: () => visible(document.querySelector("#season .sun")), start: () => {
      const x = s.sunX, y = s.sunY, size = s.sunSize;
      return (dx, dy, handle) => {
        if (handle) s.sunSize = clamp(size + Math.max(dx, dy), 40, 240);
        else { s.sunX = clamp(x + (dx / innerWidth) * 100, -90, 0); s.sunY = clamp(y + (dy / innerHeight) * 100, -5, 85); }
      };
    } },
  ];

  // ---- drawing
  const nodes = pieces.map((p) => {
    const box = document.createElement("div");
    box.className = "box";
    // the sidebar's one handle is on whichever side faces the chat
    box.innerHTML = `<b>${p.name}</b>` + (p.name === "Sidebar" ? `<i class="handle e"></i>` : p.handles.map((h) => `<i class="handle ${h}"></i>`).join(""));
    boxes.append(box);
    return box;
  });
  const draw = () => {
    pieces.forEach((p, i) => {
      const r = p.rect(), box = nodes[i];
      box.hidden = !r;
      if (r) Object.assign(box.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
      if (p.name === "Sidebar") box.querySelector(".handle")!.className = `handle ${s.sideRight ? "w" : "e"}`;
    });
    el.querySelectorAll<HTMLElement>(".bg").forEach((b) => (b.hidden = !hasPicture()));
    el.querySelectorAll<HTMLElement>(".any").forEach((b) => (b.hidden = !document.body.classList.contains("has-bg")));
    el.querySelectorAll<HTMLButtonElement>("[data-fit]").forEach((b) => b.classList.toggle("on", b.dataset.fit === s.bgFit));
    el.querySelectorAll<HTMLInputElement>("[data-k]").forEach((i) => (i.value = String(s[i.dataset.k as "bgZoom"])));
    el.querySelector("[data-flip=sidebar]")!.classList.toggle("on", s.sidebar);
    const sun = el.querySelector<HTMLElement>("[data-flip=sunOff]")!;
    sun.hidden = !document.querySelector("#season .sun");
    sun.classList.toggle("on", !s.sunOff);
  };
  const update = () => {
    applyLook();
    document.body.classList.toggle("no-sidebar", !s.sidebar);
    dispatchEvent(new Event("resize"));
    draw();
  };

  // ---- dragging
  let barAt = { x: 0, y: 0 };
  el.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, input, label") || e.button !== 0) return;
    const bar = target.closest<HTMLElement>(".bar");
    const box = target.closest<HTMLElement>(".box");
    const handle = target.closest(".handle")?.classList[1] ?? "";
    let drag: Drag;
    if (bar) {
      const x = barAt.x, y = barAt.y;
      drag = (dx, dy) => {
        barAt = { x: x + dx, y: Math.max(-44, Math.min(innerHeight - 120, y + dy)) };
        bar.style.setProperty("--bar-x", barAt.x + "px");
        bar.style.setProperty("--bar-y", barAt.y + "px");
      };
    } else if (box) drag = pieces[nodes.indexOf(box as HTMLDivElement)].start();
    else if (hasPicture()) {
      const x = s.bgX, y = s.bgY;
      drag = (dx, dy) => {
        s.bgX = snap(Math.max(-50, Math.min(150, x + (dx / innerWidth) * 100)), 50, 1);
        s.bgY = snap(Math.max(-50, Math.min(150, y + (dy / innerHeight) * 100)), 50, 1);
        el.querySelector<HTMLElement>(".guide.v")!.hidden = s.bgX !== 50;
        el.querySelector<HTMLElement>(".guide.h")!.hidden = s.bgY !== 50;
      };
    } else return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add("moving");
    const from = { x: e.clientX, y: e.clientY };
    const move = (m: PointerEvent) => { drag(m.clientX - from.x, m.clientY - from.y, handle); update(); };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.classList.remove("moving");
      el.querySelectorAll<HTMLElement>(".guide").forEach((g) => (g.hidden = true));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up, { once: true });
    el.addEventListener("pointercancel", up, { once: true });
  });
  el.addEventListener("wheel", (e) => {
    if (!hasPicture() || (e.target as HTMLElement).closest(".bar")) return;
    e.preventDefault();
    s.bgZoom = clamp(s.bgZoom * Math.exp(-e.deltaY / 500), 20, 300);
    update();
  }, { passive: false });

  // ---- toolbar
  el.querySelectorAll<HTMLInputElement>("[data-k]").forEach((i) => i.addEventListener("input", () => { s[i.dataset.k as "bgZoom"] = +i.value; update(); }));
  el.querySelectorAll<HTMLButtonElement>("[data-fit]").forEach((b) => b.addEventListener("click", () => {
    Object.assign(s, { bgFit: b.dataset.fit, bgZoom: 100, bgX: 50, bgY: 50 });
    update();
  }));
  el.querySelectorAll<HTMLButtonElement>("[data-flip]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.flip as "sidebar" | "sunOff";
    s[k] = !s[k];
    update();
  }));
  const close = () => {
    el.remove();
    removeEventListener("keydown", key, true);
    removeEventListener("resize", draw);
    save();
    overlaysChanged();
  };
  const cancel = () => { Object.assign(s, before); update(); close(); };
  const key = (e: KeyboardEvent) => {
    e.stopPropagation(); // no shortcuts while the layout is being edited
    if (e.key === "Escape") cancel();
    if (e.key === "Enter") { e.preventDefault(); close(); }
  };
  addEventListener("keydown", key, true);
  addEventListener("resize", draw);
  el.querySelector("[data-reset]")!.addEventListener("click", () => { Object.assign(s, STANDARD); update(); });
  el.querySelector("[data-cancel]")!.addEventListener("click", cancel);
  el.querySelector("[data-done]")!.addEventListener("click", close);
  update();
}
