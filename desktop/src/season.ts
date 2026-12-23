// Seasonal decoration: a sun, falling leaves, snow and a snowball, or grass. The drawings are public
// domain (see public/season/CREDITS.md). Nothing here ever takes a click.
import { asset } from "./asset";
import { state } from "./state";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export function season(): string {
  if (state.settings.season !== "auto") return state.settings.season;
  return ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"][new Date().getMonth()];
}

let shown = "", roller: number | undefined;

/** A snowball rolls along your last message, drops to the message box and bursts. */
function snowball() {
  const bubble = [...document.querySelectorAll<HTMLElement>("#conversation .msg.user")].pop();
  const box = document.querySelector<HTMLElement>("#conversation .composer");
  if (!bubble || !box || document.hidden) return;
  const a = bubble.getBoundingClientRect(), b = box.getBoundingClientRect(), size = 18;
  if (a.top < 60 || a.bottom > b.top) return; // scrolled out of sight
  const ball = document.createElement("i");
  ball.className = "snowball";
  document.body.appendChild(ball);
  const at = (x: number, y: number, turn: number, scale = 1) => ({ transform: `translate(${x}px, ${y}px) rotate(${turn}deg) scale(${scale})` });
  const top = a.top - size + 2, end = a.right - size / 2, floor = b.top - size;
  ball.animate([
    { ...at(a.left, top, 0, 0.5), offset: 0 }, { ...at(end, top, (end - a.left) * 6), offset: 0.55, easing: "cubic-bezier(.5,0,1,1)" },
    { ...at(end + 26, floor, (end - a.left) * 6 + 260, 1.25), offset: 0.92 }, { ...at(end + 30, floor, (end - a.left) * 6 + 260, 2), offset: 1, opacity: 0 },
  ], { duration: 3600, easing: "linear" }).onfinish = () => ball.remove();
}

export function applySeason() {
  const now = season();
  if (now === shown) return;
  shown = now;
  clearInterval(roller);
  document.querySelector("#season")?.remove();
  document.querySelectorAll(".snowball").forEach((e) => e.remove());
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
  if (now === "winter") layer.innerHTML = scatter((i) => `<i class="falling flake" style="${fall(i, 36, 9)};width:${3 + Math.random() * 4}px"></i>`, 36);
  if (now === "spring") {
    // tufts overlap along the bottom, tallest towards the corners
    layer.innerHTML = Array.from({ length: 90 }, (_, i) => {
      const at = (i + Math.random() * 0.8) / 90, edge = Math.abs(at - 0.5) * 2;
      const height = 12 + Math.random() * 10 + edge ** 6 * 8;
      return `<img class="tuft" src="${asset("season/grass.svg")}" alt="" style="left:${at * 102 - 2}%;height:${height}px;--flip:${Math.random() < 0.5 ? -1 : 1};animation-delay:-${Math.random() * 6}s">`;
    }).join("");
  }
  document.body.appendChild(layer);
  if (now === "winter" && !still()) roller = window.setInterval(snowball, 11_000);
}
