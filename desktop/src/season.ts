// Seasonal decoration: a sun, falling leaves, snow (snow.ts), or grass. The drawings are public
// domain (see public/season/CREDITS.md). Nothing here ever takes a click.
import { asset } from "./asset";
import { startSnow } from "./snow";
import { state } from "./state";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export function season(): string {
  if (state.settings.season !== "auto") return state.settings.season;
  return ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"][new Date().getMonth()];
}

let shown = "", stop: (() => void) | undefined;

export function applySeason() {
  const now = season();
  if (now === shown) return;
  shown = now;
  stop?.();
  stop = undefined;
  document.querySelector("#season")?.remove();
  document.body.dataset.season = now;
  if (now === "off") return;
  const layer = document.createElement("div");
  layer.id = "season";
  layer.setAttribute("aria-hidden", "true");
  const scatter = (html: (i: number) => string, n: number) => (still() ? "" : Array.from({ length: n }, (_, i) => html(i)).join(""));
  // spread evenly, then nudged, so they neither clump nor march
  const fall = (i: number, n: number, slow: number) => `left:${((i + Math.random()) / n) * 100}%;animation-duration:${slow + Math.random() * slow}s;animation-delay:-${Math.random() * slow * 2}s`;
  if (now === "summer") layer.innerHTML = `<img class="sun" src="${asset("season/sun.svg")}" alt="">`;
  if (now === "autumn") layer.innerHTML = scatter((i) => `<img class="falling leaf" src="${asset(`season/leaf${(i % 2) + 1}.svg`)}" alt="" style="${fall(i, 12, 11)};width:${18 + Math.random() * 16}px">`, 12);
  if (now === "spring") {
    // tufts overlap along the bottom, tallest towards the corners
    layer.innerHTML = Array.from({ length: 90 }, (_, i) => {
      const at = (i + Math.random() * 0.8) / 90, edge = Math.abs(at - 0.5) * 2;
      const height = 12 + Math.random() * 10 + edge ** 6 * 8;
      return `<img class="tuft" src="${asset("season/grass.svg")}" alt="" style="left:${at * 102 - 2}%;height:${height}px;--flip:${Math.random() < 0.5 ? -1 : 1};animation-delay:-${Math.random() * 6}s">`;
    }).join("");
  }
  document.body.appendChild(layer);
  if (now === "winter") stop = startSnow(layer);
}
