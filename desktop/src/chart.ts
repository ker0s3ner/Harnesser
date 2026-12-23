// Charts drawn from the JSON in a ```chart block, laid out after Epoch AI's: axes named, faint grid,
// labels on the points that matter, a dashed trend line, and the data one click away. The text comes
// from a model: every string is escaped and every number checked before it reaches the page.
import { esc } from "./md";

const COLORS = ["#199e70", "#3987e5", "#d97757", "#9b6ad6"]; // validated order, do not reshuffle
const W = 660, H = 340, L = 54, R = 16, T = 10, B = 30;
type Series = { name: string; data: (number | null)[]; labels: string[] };
type Spec = { type: "line" | "bar" | "scatter"; title: string; xLabel: string; yLabel: string; source: string; log: boolean; trend: boolean; x: string[]; series: Series[] };

function parse(text: string): Spec | null {
  try {
    const j = JSON.parse(text);
    const x: string[] = (j.x as unknown[]).slice(0, 400).map(String);
    const series: Series[] = (j.series as any[]).slice(0, 4).map((s, i) => ({ name: String(s.name ?? `Series ${i + 1}`),
      data: x.map((_, n) => (typeof s.data[n] === "number" && Number.isFinite(s.data[n]) ? s.data[n] : null)),
      labels: x.map((_, n) => String(s.labels?.[n] ?? "").slice(0, 30)) }));
    const all = series.flatMap((s) => s.data).filter((v) => v !== null) as number[];
    if (!x.length || !all.length) return null;
    return { type: j.type === "bar" || j.type === "scatter" ? j.type : "line", title: String(j.title ?? ""), xLabel: String(j.xLabel ?? ""),
      yLabel: String(j.yLabel ?? ""), source: String(j.source ?? ""), log: !!j.log && all.every((v) => v > 0), trend: !!j.trend, x, series };
  } catch { return null; }
}

const short = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e15 || (a && a < 1e-3)) return n.toExponential(0).replace("+", "");
  return a >= 1e12 ? +(n / 1e12).toFixed(1) + "T" : a >= 1e9 ? +(n / 1e9).toFixed(1) + "B" : a >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : a >= 1e4 ? +(n / 1e3).toFixed(1) + "k" : String(+n.toFixed(2));
};

/** About `count` round steps across lo..hi. */
function ticks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / count, base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * base).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.999; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function chart(text: string): HTMLElement | null {
  const spec = parse(text);
  if (!spec) return null;
  const { x, series, type, log } = spec;
  const f = (v: number) => (log ? Math.log10(v) : v);
  const all = series.flatMap((s) => s.data).filter((v): v is number => v !== null).map(f);
  let lo = Math.min(...all), hi = Math.max(...all);
  if (!log && (type === "bar" || (lo > 0 && lo < hi / 2))) lo = Math.min(0, lo);
  if (type === "bar") hi = Math.max(0, hi);
  if (lo === hi) hi = lo + 1;
  let yt: number[];
  if (log) {
    const step = Math.max(1, Math.ceil((Math.ceil(hi) - Math.floor(lo)) / 8));
    yt = [];
    for (let v = Math.floor(lo); v < Math.ceil(hi) + step; v += step) yt.push(v);
  } else yt = ticks(lo, hi, 5);
  lo = yt[0];
  hi = yt[yt.length - 1];

  // numbers (years, sizes) are placed by value; anything else is spaced evenly
  const n = x.length, inner = W - L - R, band = inner / n;
  const numeric = type !== "bar" && n > 1 && x.every((v) => v.trim() !== "" && Number.isFinite(+v));
  const xs = numeric ? x.map(Number) : x.map((_, i) => i);
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (x0 === x1) x1 = x0 + 1;
  if (type === "scatter") { const pad = (x1 - x0) * 0.04; x0 -= pad; x1 += pad; }
  const at = (v: number) => L + (inner * (v - x0)) / (x1 - x0);
  const px = (i: number) => (type === "bar" || n === 1 ? L + band * (i + 0.5) : at(xs[i]));
  const py = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);

  let svg = "";
  for (const v of yt) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${py(v)}" y2="${py(v)}"/><text x="${L - 8}" y="${py(v) + 4}" text-anchor="end">${short(log ? 10 ** v : v)}</text>`;
  if (numeric) {
    for (const v of ticks(x0, x1, 8).filter((v) => v >= x0 && v <= x1)) svg += `<line class="grid" x1="${at(v)}" x2="${at(v)}" y1="${T}" y2="${H - B}"/><text x="${at(v)}" y="${H - 10}" text-anchor="middle">${Number.isInteger(v) && Math.abs(v) < 1e5 ? v : short(v)}</text>`;
  } else {
    const every = Math.ceil(n / 9);
    x.forEach((label, i) => { if (i % every === 0) svg += `<line class="grid" x1="${px(i)}" x2="${px(i)}" y1="${T}" y2="${H - B}"/><text x="${px(i)}" y="${H - 10}" text-anchor="middle">${esc(label.slice(0, 12))}</text>`; });
  }

  series.forEach((s, k) => {
    const color = COLORS[k];
    if (type === "bar") {
      const width = Math.min(30, (band * 0.72) / series.length);
      s.data.forEach((v, i) => {
        if (v === null) return;
        const left = px(i) - (width * series.length) / 2 + width * k, base = py(log ? lo : 0);
        svg += `<rect x="${left + 1}" y="${Math.min(py(f(v)), base)}" width="${Math.max(1, width - 2)}" height="${Math.abs(py(f(v)) - base)}" rx="3" fill="${color}"/>`;
      });
      return;
    }
    if (type === "line") {
      let path = "", pen = "M";
      s.data.forEach((v, i) => { if (v === null) pen = "M"; else { path += `${pen}${px(i)} ${py(f(v))}`; pen = "L"; } });
      svg += `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    if (type === "scatter" || n <= 30) s.data.forEach((v, i) => { if (v !== null) svg += `<circle cx="${px(i)}" cy="${py(f(v))}" r="4" fill="${color}" fill-opacity="${type === "scatter" ? 0.55 : 1}" stroke="${color}"/>`; });
  });

  // least squares over the first series; on a log scale the slope is a growth rate
  if (spec.trend && type !== "bar") {
    const pts = series[0].data.map((v, i) => (v === null ? null : [xs[i], f(v)])).filter(Boolean) as number[][];
    if (pts.length > 2) {
      const mx = pts.reduce((t, p) => t + p[0], 0) / pts.length, my = pts.reduce((t, p) => t + p[1], 0) / pts.length;
      const slope = pts.reduce((t, p) => t + (p[0] - mx) * (p[1] - my), 0) / (pts.reduce((t, p) => t + (p[0] - mx) ** 2, 0) || 1);
      const a = Math.min(...pts.map((p) => p[0])), b = Math.max(...pts.map((p) => p[0]));
      const ya = py(my + slope * (a - mx)), yb = py(my + slope * (b - mx)), xa = numeric ? at(a) : px(a), xb = numeric ? at(b) : px(b);
      const per = /year/i.test(spec.xLabel) || xs.every((v) => v > 1900 && v < 2200) ? "/year" : "/step";
      const label = log ? `${+(10 ** slope).toFixed(1)}×${per}` : `${slope >= 0 ? "+" : ""}${short(slope)}${per}`;
      const turn = (Math.atan2(yb - ya, xb - xa) * 180) / Math.PI, cx = (xa + xb) / 2, cy = (ya + yb) / 2;
      svg += `<line class="trend" x1="${xa}" y1="${ya}" x2="${xb}" y2="${yb}"/><text class="rate" x="${cx}" y="${cy - 6}" text-anchor="middle" transform="rotate(${turn} ${cx} ${cy})">${label}</text>`;
    }
  }

  // direct labels, skipping any that would sit on one already placed
  const taken: [number, number, number][] = series.flatMap((s) => s.data.flatMap((v, i) => (v === null ? [] : [[px(i) - 5, py(f(v)) + 4, 10] as [number, number, number]])));
  series.forEach((s, k) => s.data.forEach((v, i) => {
    const name = s.labels[i];
    if (v === null || !name) return;
    // beside the point, on whichever side and height is free
    const width = name.length * 6.2;
    const spot = [[8, -6], [-8 - width, -6], [8, 14], [-8 - width, 14]].map(([dx, dy]) => [px(i) + dx, py(f(v)) + dy])
      .find(([x, y]) => x >= L && x + width <= W - R && !taken.some(([a, b, w]) => Math.abs(b - y) < 11 && x < a + w && a < x + width));
    if (!spot) return;
    const [left, y] = spot;
    taken.push([left, y, width]);
    svg += `<text class="point" x="${left}" y="${y}" fill="${COLORS[k]}" style="fill:${COLORS[k]}">${esc(name)}</text>`;
  }));

  const el = document.createElement("figure");
  el.className = "chart";
  const table = `<table><tr><th>${esc(spec.xLabel)}</th>${series.map((s) => `<th>${esc(s.name)}</th>`).join("")}</tr>${x.map((v, i) => `<tr><th>${esc(series.map((s) => s.labels[i]).find(Boolean) ?? v)}</th>${series.map((s) => `<td>${s.data[i] ?? ""}</td>`).join("")}</tr>`).join("")}</table>`;
  el.innerHTML = `<div class="head">${spec.title ? `<figcaption>${esc(spec.title)}</figcaption>` : ""}<span class="seg"><button data-view="graph" class="on">Graph</button><button data-view="table">Table</button></span></div>
    ${series.length > 1 ? `<div class="legend">${series.map((s, k) => `<span><i style="background:${COLORS[k]}"></i>${esc(s.name)}</span>`).join("")}</div>` : ""}
    <div class="graph">${spec.yLabel ? `<div class="axis">${esc(spec.yLabel)}${log ? " (log scale)" : ""}</div>` : ""}
    <div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || "chart")}">${svg}<line class="cross" y1="${T}" y2="${H - B}" hidden="true"/></svg><div class="tip" hidden></div></div>
    ${spec.xLabel ? `<div class="axis x">${esc(spec.xLabel)}</div>` : ""}</div>
    <div class="data" hidden>${table}</div>
    <div class="foot"><span>${spec.source ? "Source: " + esc(spec.source) : ""}</span><button data-csv>Copy data</button></div>`;
  const q = <T extends Element = HTMLElement>(s: string) => el.querySelector(s) as unknown as T;
  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.view) {
      el.querySelectorAll<HTMLElement>("[data-view]").forEach((v) => v.classList.toggle("on", v === b));
      q(".graph").hidden = b.dataset.view !== "graph";
      q(".data").hidden = b.dataset.view !== "table";
    }
    if ("csv" in b.dataset) {
      const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      navigator.clipboard.writeText([[spec.xLabel || "x", ...series.map((s) => s.name)], ...x.map((v, i) => [v, ...series.map((s) => String(s.data[i] ?? ""))])].map((r) => r.map(cell).join(",")).join("\n"));
      b.textContent = "Copied";
    }
  });
  const plot = q(".plot"), tip = q(".tip"), cross = q<SVGLineElement>(".cross");
  plot.addEventListener("pointermove", (e) => {
    const box = plot.getBoundingClientRect(), mx = ((e.clientX - box.left) / box.width) * W, my = ((e.clientY - box.top) / box.height) * H;
    let i = 0, best = Infinity;
    for (let k = 0; k < n; k++) {
      // scattered points are picked by closeness, everything else by column
      const d = type === "scatter" ? Math.min(...series.map((s) => (s.data[k] === null ? Infinity : Math.hypot(px(k) - mx, py(f(s.data[k]!)) - my)))) : Math.abs(px(k) - mx);
      if (d < best) { best = d; i = k; }
    }
    cross.removeAttribute("hidden");
    cross.setAttribute("x1", String(px(i))); cross.setAttribute("x2", String(px(i)));
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(series.map((s) => s.labels[i]).find(Boolean) ?? x[i])}</b>${type === "scatter" ? `<span>${esc(spec.xLabel || "x")}<em>${esc(x[i])}</em></span>` : ""}${series.map((s, k) => (s.data[i] === null ? "" : `<span><i style="background:${COLORS[k]}"></i>${esc(s.name)}<em>${short(s.data[i]!)}</em></span>`)).join("")}`;
    const left = (px(i) / W) * box.width;
    tip.style.left = `${left > box.width / 2 ? left - tip.offsetWidth - 10 : left + 10}px`;
  });
  plot.addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("hidden", "true"); });
  return el;
}
