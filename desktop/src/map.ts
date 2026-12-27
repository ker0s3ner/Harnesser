// Maps drawn from the JSON in a ```map block: OpenStreetMap tiles with numbered places, dragged to pan.
// The text comes from a model: every string is escaped and every number checked before it reaches the page.
import { invoke } from "./api";
import { esc } from "./md";

const T = 256, H = 320, MAX = 18;
type Place = { lat: number; lon: number; name: string; note: string };
type Spec = { title: string; places: Place[]; zoom: number | null; route: boolean };

export function parseMap(text: string): Spec | null {
  try {
    const j = JSON.parse(text);
    const places: Place[] = (j.markers as any[])
      .filter((m) => typeof m?.lat === "number" && typeof m.lon === "number" && Math.abs(m.lat) <= 85 && Math.abs(m.lon) <= 180)
      .slice(0, 30)
      .map((m) => ({ lat: m.lat, lon: m.lon, name: String(m.name ?? "").slice(0, 80), note: String(m.note ?? "").slice(0, 160) }));
    if (!places.length) return null;
    return { title: String(j.title ?? ""), places, route: !!j.route,
      zoom: Number.isFinite(j.zoom) ? Math.max(1, Math.min(MAX, Math.round(j.zoom))) : null };
  } catch { return null; }
}

/** Longitude and latitude as fractions of the whole world's square (Web Mercator). */
export const project = (lat: number, lon: number): [number, number] => {
  const s = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};

/** The centre and closest zoom that show every place in a box this size. */
export function fit(places: { lat: number; lon: number }[], width: number, height: number) {
  const at = places.map((p) => project(p.lat, p.lon)), xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
  let zoom = places.length > 1 ? MAX - 2 : 12; // one place: its town
  while (zoom > 1 && (w * T * 2 ** zoom > width - 80 || h * T * 2 ** zoom > height - 90)) zoom--;
  return { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2, zoom };
}

// The app fetches and keeps the tiles; the web demo, which has no app, lets the browser do it.
const tiles = new Map<string, Promise<string>>();
function tile(z: number, x: number, y: number): Promise<string> {
  const key = `${z}/${x}/${y}`, web = `https://tile.openstreetmap.org/${key}.png`;
  let got = tiles.get(key);
  if (!got) {
    got = invoke<string | null>("map_tile", { z, x, y }).then((data) => data ?? web);
    got.catch(() => tiles.delete(key)); // try again next time it is wanted
    tiles.set(key, got);
    if (tiles.size > 400) tiles.delete(tiles.keys().next().value!);
  }
  return got;
}

export function map(text: string): HTMLElement | null {
  const spec = parseMap(text);
  if (!spec) return null;
  const { places, route } = spec;
  const el = document.createElement("figure");
  el.className = "map";
  el.innerHTML = `${spec.title ? `<figcaption>${esc(spec.title)}</figcaption>` : ""}
    <div class="view"><div class="tiles"></div><svg></svg><div class="pins"></div>
      <div class="zoom"><button data-z="1" title="Zoom in">+</button><button data-z="-1" title="Zoom out">−</button><button data-z="0" title="Show all">⤢</button></div>
      <span class="credit">© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></span></div>
    <ol>${places.map((p, i) => `<li><button data-p="${i}"><i>${i + 1}</i><b>${esc(p.name || `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`)}</b>${p.note ? `<span>${esc(p.note)}</span>` : ""}</button><a href="https://www.openstreetmap.org/?mlat=${p.lat}&amp;mlon=${p.lon}#map=15/${p.lat}/${p.lon}">Open</a></li>`).join("")}</ol>`;
  const q = <E extends Element = HTMLElement>(s: string) => el.querySelector(s) as unknown as E;
  const view = q(".view"), layer = q(".tiles"), line = q<SVGSVGElement>("svg"), pins = q(".pins");
  view.style.height = `${H}px`;
  pins.innerHTML = places.map((p, i) => `<i title="${esc(p.name)}">${i + 1}</i>`).join("");

  let at = { x: 0, y: 0, zoom: 1 }, width = 0, moved = false;
  const shown = new Map<string, HTMLImageElement>();
  const draw = () => {
    if (!width) return;
    const n = 2 ** at.zoom, left = at.x * n * T - width / 2, top = at.y * n * T - H / 2;
    const wanted = new Set<string>();
    for (let ty = Math.max(0, Math.floor(top / T)); ty <= Math.min(n - 1, Math.floor((top + H) / T)); ty++) {
      for (let tx = Math.floor(left / T); tx <= Math.floor((left + width) / T); tx++) {
        const key = `${at.zoom}/${tx}/${ty}`;
        wanted.add(key);
        let img = shown.get(key);
        if (!img) {
          img = new Image();
          img.alt = "";
          img.draggable = false;
          shown.set(key, img);
          layer.append(img);
          const own = img;
          tile(at.zoom, ((tx % n) + n) % n, ty).then((src) => { own.src = src; }, () => view.classList.add("offline"));
        }
        img.style.transform = `translate(${Math.round(tx * T - left)}px, ${Math.round(ty * T - top)}px)`;
      }
    }
    shown.forEach((img, key) => { if (!wanted.has(key)) { img.remove(); shown.delete(key); } });
    const spots = places.map((p) => { const [x, y] = project(p.lat, p.lon); return [x * n * T - left, y * n * T - top]; });
    spots.forEach(([x, y], i) => { (pins.children[i] as HTMLElement).style.transform = `translate(${x}px, ${y}px)`; });
    line.innerHTML = route ? `<polyline points="${spots.map((s) => s.join(",")).join(" ")}"/>` : "";
  };
  const all = () => {
    at = fit(places, width, H);
    if (spec.zoom) at.zoom = spec.zoom;
  };
  const zoom = (by: number, dx = 0, dy = 0) => {
    const next = Math.max(1, Math.min(MAX, at.zoom + by));
    if (next === at.zoom) return;
    // what is under the pointer stays under it
    const was = T * 2 ** at.zoom, now = T * 2 ** next;
    at = { x: at.x + dx / was - dx / now, y: at.y + dy / was - dy / now, zoom: next };
    moved = true;
    draw();
  };
  new ResizeObserver(() => {
    if (view.clientWidth === width || !view.clientWidth) return;
    width = view.clientWidth;
    if (!moved) all();
    draw();
  }).observe(view);

  let from: { x: number; y: number } | null = null;
  view.addEventListener("pointerdown", (e) => {
    if ((e.target as Element).closest("button, a")) return;
    from = { x: e.clientX, y: e.clientY };
    view.setPointerCapture(e.pointerId);
  });
  view.addEventListener("pointermove", (e) => {
    if (!from) return;
    const size = T * 2 ** at.zoom;
    at.x -= (e.clientX - from.x) / size;
    at.y = Math.max(0, Math.min(1, at.y - (e.clientY - from.y) / size));
    from = { x: e.clientX, y: e.clientY };
    moved = true;
    draw();
  });
  view.addEventListener("pointerup", () => (from = null));
  view.addEventListener("pointercancel", () => (from = null));
  // a plain scroll belongs to the chat; a pinch (or ctrl + scroll) zooms the map
  let turned = 0;
  view.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    turned += e.deltaY;
    if (Math.abs(turned) < 12) return;
    const box = view.getBoundingClientRect();
    zoom(turned < 0 ? 1 : -1, e.clientX - box.left - width / 2, e.clientY - box.top - H / 2);
    turned = 0;
  }, { passive: false });
  view.addEventListener("dblclick", (e) => {
    if ((e.target as Element).closest("button, a")) return;
    const box = view.getBoundingClientRect();
    zoom(1, e.clientX - box.left - width / 2, e.clientY - box.top - H / 2);
  });
  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.z === "0") { moved = false; all(); draw(); }
    else if (b.dataset.z) zoom(Number(b.dataset.z));
    else if (b.dataset.p) {
      const p = places[Number(b.dataset.p)], [x, y] = project(p.lat, p.lon);
      at = { x, y, zoom: Math.max(at.zoom, 14) };
      moved = true;
      draw();
    }
  });
  return el;
}
