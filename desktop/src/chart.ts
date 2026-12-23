// Line and bar charts drawn from the JSON in a ```chart block. The text comes from a model: every
// string is escaped and every number checked before it reaches the page.
import { esc } from "./md";

const COLORS = ["#3987e5", "#d97757", "#9b6ad6", "#199e70"]; // validated order, do not reshuffle
const W = 640, H = 300, L = 52, R = 14, T = 12, B = 30;
type Spec = { type: "line" | "bar"; title: string; x: string[]; series: { name: string; data: (number | null)[] }[] };

function parse(text: string): Spec | null {
  try {
    const j = JSON.parse(text);
    const x: string[] = (j.x as unknown[]).slice(0, 200).map(String);
    const series = (j.series as any[]).slice(0, 4).map((s, i) => ({ name: String(s.name ?? `Series ${i + 1}`),
      data: x.map((_, n) => (typeof s.data[n] === "number" && Number.isFinite(s.data[n]) ? s.data[n] : null)) }));
    if (!x.length || !series.some((s) => s.data.some((v) => v !== null))) return null;
    return { type: j.type === "bar" ? "bar" : "line", title: String(j.title ?? ""), x, series };
  } catch { return null; }
}

const short = (n: number) => (Math.abs(n) >= 1e9 ? +(n / 1e9).toFixed(1) + "B" : Math.abs(n) >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : Math.abs(n) >= 1e4 ? +(n / 1e3).toFixed(1) + "k" : String(+n.toFixed(2)));

export function chart(text: string): HTMLElement | null {
  const spec = parse(text);
  if (!spec) return null;
  const all = spec.series.flatMap((s) => s.data).filter((v): v is number => v !== null);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (spec.type === "bar" || lo > 0 && lo < hi / 2) lo = Math.min(0, lo);
  if (spec.type === "bar") hi = Math.max(0, hi);
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / 4, base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * base).find((s) => s >= raw)!;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const n = spec.x.length, inner = W - L - R;
  const band = inner / n;
  const px = (i: number) => (spec.type === "bar" || n === 1 ? L + band * (i + 0.5) : L + (inner * i) / (n - 1));
  const py = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  let svg = "";
  for (let v = lo; v <= hi + step / 2; v += step) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${py(v)}" y2="${py(v)}"/><text x="${L - 8}" y="${py(v) + 4}" text-anchor="end">${short(v)}</text>`;
  const every = Math.ceil(n / 10);
  spec.x.forEach((label, i) => { if (i % every === 0) svg += `<text x="${px(i)}" y="${H - 10}" text-anchor="middle">${esc(label.slice(0, 12))}</text>`; });
  spec.series.forEach((s, k) => {
    const color = COLORS[k];
    if (spec.type === "bar") {
      const width = Math.min(28, (band * 0.72) / spec.series.length);
      s.data.forEach((v, i) => {
        if (v === null) return;
        const x = px(i) - (width * spec.series.length) / 2 + width * k;
        svg += `<rect x="${x + 1}" y="${Math.min(py(v), py(0))}" width="${Math.max(1, width - 2)}" height="${Math.abs(py(v) - py(0))}" rx="3" fill="${color}"/>`;
      });
    } else {
      let path = "", pen = "M";
      s.data.forEach((v, i) => { if (v === null) pen = "M"; else { path += `${pen}${px(i)} ${py(v)}`; pen = "L"; } });
      svg += `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (n <= 30) s.data.forEach((v, i) => { if (v !== null) svg += `<circle cx="${px(i)}" cy="${py(v)}" r="3.5" fill="${color}"/>`; });
    }
  });
  const el = document.createElement("figure");
  el.className = "chart";
  el.innerHTML = `${spec.title ? `<figcaption>${esc(spec.title)}</figcaption>` : ""}
    ${spec.series.length > 1 ? `<div class="legend">${spec.series.map((s, k) => `<span><i style="background:${COLORS[k]}"></i>${esc(s.name)}</span>`).join("")}</div>` : ""}
    <div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || "chart")}">${svg}<line class="cross" y1="${T}" y2="${H - B}" hidden="true"/></svg><div class="tip" hidden></div></div>
    <details><summary>Table</summary><table><tr><th></th>${spec.series.map((s) => `<th>${esc(s.name)}</th>`).join("")}</tr>${spec.x.map((x, i) => `<tr><th>${esc(x)}</th>${spec.series.map((s) => `<td>${s.data[i] ?? ""}</td>`).join("")}</tr>`).join("")}</table></details>`;
  const plot = el.querySelector<HTMLElement>(".plot")!, tip = el.querySelector<HTMLElement>(".tip")!, cross = el.querySelector<SVGLineElement>(".cross")!;
  plot.addEventListener("pointermove", (e) => {
    const box = plot.getBoundingClientRect(), at = ((e.clientX - box.left) / box.width) * W;
    let i = 0;
    for (let k = 1; k < n; k++) if (Math.abs(px(k) - at) < Math.abs(px(i) - at)) i = k;
    cross.removeAttribute("hidden");
    cross.setAttribute("x1", String(px(i))); cross.setAttribute("x2", String(px(i)));
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(spec.x[i])}</b>${spec.series.map((s, k) => `<span><i style="background:${COLORS[k]}"></i>${esc(s.name)}<em>${s.data[i] ?? "–"}</em></span>`).join("")}`;
    const left = (px(i) / W) * box.width;
    tip.style.left = `${left > box.width / 2 ? left - tip.offsetWidth - 10 : left + 10}px`;
  });
  plot.addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("hidden", "true"); });
  return el;
}
