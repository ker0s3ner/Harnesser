// The Usage screen: cost and tokens from the assistants' own logs, and how much of each plan is left.
import { invoke } from "./api";
import { logo } from "./logo";
import { I } from "./icons";
import { esc } from "./md";
import { dialog, menuAt } from "./menu";
import { PROVIDERS } from "./providers";
import { installed, save, state, ui } from "./state";
import { refreshUsage, resets, until, useReset, windows } from "./usage";
import { confirmBox } from "./menu";
import { checkResets } from "./resets";

type Row = { hour: number; provider: string; model: string; session: number; input: number; read: number; write: number; write_long: number; output: number; thinking: number };
export type Price = { model: string; as: string; input: number; output: number; read: number | null; write: number | null };
type Rate = { input: number; output: number; read: number; write: number; long: number };

// fixed per assistant, never by rank, and checked for colour-blind separation
const COLOR: Record<string, string> = { claude: "#d97757", codex: "#3987e5", opencode: "#199e70" };
const RANGES = [["1", "Past 24h"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"]];
const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const tokensOf = (r: Row) => r.input + r.read + r.write + r.write_long + r.output;
const short = (n: number) => n >= 1e9 ? (n / 1e9).toFixed(n >= 1e10 ? 1 : 2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(Math.round(n));
const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const name = (p: string) => PROVIDERS[p]?.label ?? p;

let rows: Row[] = [], table: Record<string, any> = {};
const view = { days: "30", tab: "cost" as "cost" | "tokens" | "limits", by: "model" as "model" | "time", hidden: new Set<string>() };

const custom = () => state.settings.prices as Price[];
function rate(model: string): Rate | null {
  const mine = custom().find((p) => p.model === model);
  if (mine && !mine.as) {
    const m = 1e-6, write = (mine.write ?? mine.input) * m;
    return { input: mine.input * m, output: mine.output * m, read: (mine.read ?? mine.input) * m, write, long: write };
  }
  const id = mine?.as || model;
  // newer releases often appear in the logs before the price list: don't guess a price for them
  const e = table[id] ?? table[`openai/${id}`] ?? table[`anthropic/${id}`] ?? table[id.replace(/-\d{8}$/, "")];
  if (e?.input_cost_per_token == null) return null;
  const input = e.input_cost_per_token, write = e.cache_creation_input_token_cost ?? input;
  return { input, output: e.output_cost_per_token ?? 0, read: e.cache_read_input_token_cost ?? input, write, long: e.cache_creation_input_token_cost_above_1hr ?? write };
}

/** [input, cache read, cache write, output] in dollars, or zeros for a model without a price. */
function parts(r: Row): number[] {
  const p = rate(r.model);
  return p ? [r.input * p.input, r.read * p.read, r.write * p.write + r.write_long * p.long, r.output * p.output] : [0, 0, 0, 0];
}
const cost = (r: Row) => sum(parts(r), (x) => x);
const value = (r: Row) => (view.tab === "cost" ? cost(r) : tokensOf(r));
const show = (n: number) => (view.tab === "cost" ? money(n) : short(n));

export async function usagePage(tab?: typeof view.tab) {
  if (tab) view.tab = tab;
  const d = dialog(`<header class="bar"></header><div class="body"><p class="none">Reading your logs…</p></div>`, "full");
  const head = d.el.querySelector<HTMLElement>(".bar")!, body = d.el.querySelector<HTMLElement>(".body")!;
  let loading = true;

  const load = async () => {
    loading = true;
    draw();
    // limits come in on their own: the logs can take longer to read
    void refreshUsage(true).then(() => { if (view.tab === "limits") draw(); });
    const [found, prices] = await Promise.all([invoke<Row[]>("usage_scan").catch(() => []), invoke<string>("usage_prices").catch(() => "{}")]);
    rows = found ?? [];
    try { table = JSON.parse(prices || "{}"); } catch { table = {}; }
    loading = false;
    draw();
  };

  const draw = () => {
    if (!d.el.isConnected) return;
    head.innerHTML = `<span class="crumb">Usage</span><i>/</i><button data-providers>${view.hidden.size ? "Some providers" : "All providers"} ${I.chevron}</button>
      <i>/</i><button data-prices>Model prices</button><span class="grow"></span>
      ${view.tab === "limits" ? "" : `<div class="seg">${RANGES.map(([v, l]) => `<button data-days="${v}" class="${view.days === v ? "on" : ""}">${l}</button>`).join("")}</div>`}
      <div class="seg">${["cost", "tokens", "limits"].map((t) => `<button data-tab="${t}" class="${view.tab === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
      <button class="icon" data-reload title="Read again">${I.retry}</button><button class="icon" data-close title="Close">${I.close}</button>`;
    if (view.tab === "limits") return limits();
    if (loading) { body.innerHTML = '<p class="none">Reading your logs…</p>'; return; }
    report();
  };

  const limits = () => {
    const now = Date.now() / 1000;
    const left = (s: number) => s >= 86_400 ? `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    // everything that is running low, soonest back first
    const coming = installed().filter((p) => !view.hidden.has(p.key)).flatMap((p) => windows(p.key).map((w) => ({ p, w })))
      .filter(({ w }) => w.used > 0 && w.resets > now).sort((a, b) => a.w.resets - b.w.resets);
    const when = (at: number) => new Date(at * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
    body.innerHTML = `<div class="page">${coming.length ? `<h3>Coming back</h3><div class="coming">${coming.map(({ p, w }) =>
      `<div>${logo(p.key)}<span>${esc(p.label)} ${w.label === "session" ? "session" : "week"}</span><small>${Math.round((1 - w.used) * 100)}% left now</small><b>in ${left(w.resets - now)}</b><small>${when(w.resets)}</small></div>`).join("")}</div>` : ""}${installed().filter((p) => !p.local && !view.hidden.has(p.key)).map((p) => {
      const found = windows(p.key).map((w) => {
        const span = w.label === "session" ? 5 * 3600 : 7 * 86_400, reset = w.resets - now;
        // the white tick is where you would be if you spent the allowance evenly
        const pace = reset > 0 && reset <= span ? Math.round((reset / span) * 100) : null;
        const free = Math.round((1 - w.used) * 100);
        return `<div class="limit"><div><small>${w.label === "session" ? "Session" : "Weekly"}</small><b>${free}%</b> <small>left</small></div>
          <div class="gauge"><u style="width:${free}%;background:${p.color}"></u>${pace === null ? "" : `<i style="left:${pace}%" title="Even pace"></i>`}${reset > 0 ? `<em>↻ ${left(reset)}</em>` : ""}</div></div>`;
      }).join("");
      const none = ["claude", "codex", "antigravity"].includes(p.key) ? "No answer yet. Press ↻ above, or check that you are signed in." : "This tool doesn't report its limits.";
      return `<h3>${logo(p.key)} ${esc(p.label)}</h3>${found || `<p class="none">${none}</p>`}${saved(p.key)}`;
    }).join("") || '<p class="none">No assistants with limits.</p>'}
      <h3>When a limit resets</h3>
      ${([["resetNotice", "Tell me"], ["resumeQueue", "Send the message that ran out, and what was queued after it"]] as const).map(([key, text]) =>
        `<label class="check"><input type="checkbox" data-opt="${key}" ${state.settings[key] ? "checked" : ""}>${text}</label>`).join("")}</div>`;
  };

  /** Resets you can spend. Codex can be asked; Claude's are used on its own website. */
  const saved = (key: string) => {
    if (key === "claude") return `<div class="resets"><span>Claude only lets a reset be used on its own site: Settings → Usage. It opens here, beside your chat.</span><button data-claude>Use a Claude reset</button></div>`;
    if (key !== "codex") return "";
    if (!resets.count) return `<div class="resets"><span>No saved resets.</span></div>`;
    const expires = (at: number | null) => (at ? ` · expires in ${until(at)}` : "");
    const list = resets.list.length ? resets.list : [{ id: "", title: null, description: null, expiresAt: null }];
    return `<div class="resets"><span><b>${resets.count}</b> saved reset${resets.count > 1 ? "s" : ""}</span></div>` +
      list.map((r) => `<div class="resets"><span>${esc(r.title ?? "Limit reset")}${expires(r.expiresAt)}</span><button data-use="${esc(r.id)}">Use</button></div>`).join("");
  };

  const report = () => {
    const hourly = view.days === "1", step = hourly ? 1 : 24;
    const offset = -new Date().getTimezoneOffset() / 60;
    const slot = (hour: number) => Math.floor((hour + offset) / step);
    const last = slot(Math.floor(Date.now() / 3_600_000)), count = hourly ? 24 : +view.days;
    const picked = rows.filter((r) => !view.hidden.has(r.provider) && slot(r.hour) > last - count && slot(r.hour) <= last);
    const label = (s: number) => hourly
      ? new Date((s - offset) * 3_600_000).toLocaleTimeString([], { hour: "numeric" })
      : new Date(s * 86_400_000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const providers = [...new Set(picked.map((r) => r.provider))].map((p) => {
      const mine = picked.filter((r) => r.provider === p);
      return { p, mine, value: sum(mine, value), sessions: new Set(mine.map((r) => r.session)).size };
    }).sort((a, b) => b.value - a.value);
    if (!picked.length) { body.innerHTML = '<p class="none">No usage in this period.</p>'; return; }

    const total = sum(picked, value), all = sum(picked, tokensOf);
    const series = providers.map((x) => {
      const points = Array<number>(count).fill(0);
      for (const r of x.mine) points[slot(r.hour) - (last - count + 1)] += value(r);
      return { ...x, points };
    });
    const top = Math.max(...series.flatMap((s) => s.points)) || 1;
    const W = 660, H = 210, x = (i: number) => (i / (count - 1)) * W, y = (v: number) => H - (v / top) * (H - 8);
    // curves that never overshoot: control points stay level with their own end
    const path = (pts: number[]) => pts.map((v, i) => i ? `C${x(i - 0.5)},${y(pts[i - 1])} ${x(i - 0.5)},${y(v)} ${x(i)},${y(v)}` : `M0,${y(v)}`).join("");
    const chart = `<div class="chart"><h3>${hourly ? "Hourly" : "Daily"} ${view.tab === "cost" ? "cost" : "tokens"}</h3>
      <div class="plot"><div class="yaxis">${[1, 0.5, 0].map((f) => `<span>${show(top * f)}</span>`).join("")}</div>
      <div class="area"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${[1, 0.5].map((f) => `<line x1="0" x2="${W}" y1="${y(top * f)}" y2="${y(top * f)}"/>`).join("")}
        ${series.map((s) => `<path d="${path(s.points)}L${W},${H}L0,${H}Z" fill="${COLOR[s.p]}" fill-opacity=".1"/><path d="${path(s.points)}" fill="none" stroke="${COLOR[s.p]}" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join("")}
      </svg><i class="cross" hidden></i><div class="tip" hidden></div></div></div>
      <div class="xaxis"><span>${label(last - count + 1)}</span><span>${label(last - Math.floor(count / 2))}</span><span>${label(last)}</span></div></div>`;

    const by = [0, 1, 2, 3].map((i) => sum(picked, (r) => view.tab === "cost" ? parts(r)[i] : [r.input, r.read, r.write + r.write_long, r.output][i]));
    const saved = sum(picked, (r) => { const p = rate(r.model); return p ? r.read * (p.input - p.read) : 0; });
    const kinds = ["Input", "Cache read", "Cache write", "Output"];
    const groups = new Map<string, Row[]>();
    for (const r of picked) {
      const key = view.by === "model" ? `${r.provider}\n${r.model}` : String(slot(r.hour));
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
    }
    const listed = [...groups].map(([key, mine]) => ({ key, mine, value: sum(mine, value) }))
      .sort((a, b) => view.by === "model" ? b.value - a.value : +b.key - +a.key);
    const unpriced = [...new Set(picked.filter((r) => !rate(r.model)).map((r) => r.model))];

    body.innerHTML = `<div class="page">
      <div class="top"><div class="summary"><h1>${show(total)}</h1><small>${sum(providers, (p) => p.sessions)} sessions${view.tab === "cost" ? " · at API list prices" : ""}</small>
        ${providers.map((s) => `<div class="who"><i style="background:${COLOR[s.p]}"></i>${logo(s.p)}<span>${esc(name(s.p))} <small>${s.sessions} session${s.sessions === 1 ? "" : "s"}</small></span><b>${show(s.value)}</b>
          <small class="sub">${((s.value / (total || 1)) * 100).toFixed(1)}% · ${view.tab === "cost" ? short(sum(s.mine, tokensOf)) + " tokens" : money(sum(s.mine, cost))}</small></div>`).join("")}</div>${chart}</div>
      <h3>Totals</h3><div class="stats">${[["Processed tokens", short(all)], ["Cached input", short(sum(picked, (r) => r.read))], ["Uncached input", short(sum(picked, (r) => r.input + r.write + r.write_long))],
        ["Output", short(sum(picked, (r) => r.output))], ["Cache savings", money(saved)]].map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`).join("")}</div>
      <h3>${view.tab === "cost" ? "Cost" : "Tokens"} by type</h3><div class="share">${by.map((v, i) => v ? `<i class="k${i}" style="flex:${v}" title="${kinds[i]} ${show(v)}"></i>` : "").join("")}</div>
      <div class="keys">${kinds.map((k, i) => `<span><i class="k${i}"></i>${k} <b>${show(by[i])}</b></span>`).join("")}</div>
      <div class="split"><h3>Breakdown</h3><div class="seg"><button data-by="model" class="${view.by === "model" ? "on" : ""}">Model</button><button data-by="time" class="${view.by === "time" ? "on" : ""}">${hourly ? "Hour" : "Day"}</button></div></div>
      <table><tr><th>#</th><th>${view.by === "model" ? "Model" : hourly ? "Hour" : "Day"}</th><th>Cost</th><th>Share</th><th>Tokens</th></tr>
        ${listed.map((g, i) => {
          const [p, model] = view.by === "model" ? g.key.split("\n") : ["", ""];
          const priced = view.by !== "model" || rate(model);
          return `<tr><td>${i + 1}</td><td>${view.by === "model" ? `${logo(p)} ${esc(model)}<u style="width:${(g.value / (listed[0].value || 1)) * 200}px;background:${COLOR[p]}"></u>` : esc(label(+g.key))}</td>
            <td>${priced ? money(sum(g.mine, cost)) : "Unpriced"}</td><td>${((g.value / (total || 1)) * 100).toFixed(1)}%</td><td>${short(sum(g.mine, tokensOf))}</td></tr>`;
        }).join("")}</table>
      <p class="none">Read from the Claude Code, Codex and OpenCode logs on this computer. Cost is an estimate, not your bill.${unpriced.length ? ` No price for ${unpriced.map(esc).join(", ")}: add one under Model prices.` : ""}</p></div>`;

    const area = body.querySelector<HTMLElement>(".area")!, tip = area.querySelector<HTMLElement>(".tip")!, cross = area.querySelector<HTMLElement>(".cross")!;
    area.addEventListener("mousemove", (e) => {
      const r = area.getBoundingClientRect();
      const i = Math.max(0, Math.min(count - 1, Math.round(((e.clientX - r.left) / r.width) * (count - 1))));
      const at = (i / (count - 1)) * r.width;
      tip.hidden = cross.hidden = false;
      cross.style.left = at + "px";
      tip.innerHTML = `<small>${label(last - count + 1 + i)}</small>${series.map((s) => `<div><i style="background:${COLOR[s.p]}"></i>${esc(name(s.p))}<b>${show(s.points[i])}</b></div>`).join("")}
        <div class="total">Total<b>${show(sum(series, (s) => s.points[i]))}</b></div>`;
      tip.style.left = (at > r.width / 2 ? at - tip.offsetWidth - 12 : at + 12) + "px";
    });
    area.addEventListener("mouseleave", () => { tip.hidden = cross.hidden = true; });
  };

  d.el.addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement, key = t.dataset.opt as "resetNotice" | "resumeQueue" | undefined;
    if (key) { state.settings[key] = t.checked; save(); }
  });
  d.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("close" in b.dataset) return d.close();
    if ("claude" in b.dataset) { d.close(); return ui.browser("https://claude.ai/settings/usage"); }
    if ("use" in b.dataset) return void spend(b.dataset.use || null).then(draw);
    if ("reload" in b.dataset) return void load();
    if ("prices" in b.dataset) return prices(draw);
    if ("providers" in b.dataset) {
      const all = [...new Set([...rows.map((r) => r.provider), ...installed().filter((p) => !p.local).map((p) => p.key)])];
      return menuAt(b, [{ label: "All providers", checked: !view.hidden.size, run: () => { view.hidden.clear(); draw(); } }, "-",
        ...all.map((p) => ({ label: name(p), checked: !view.hidden.has(p), run: () => { view.hidden.has(p) ? view.hidden.delete(p) : view.hidden.add(p); draw(); } }))]);
    }
    if (b.dataset.days) view.days = b.dataset.days;
    if (b.dataset.tab) view.tab = b.dataset.tab as typeof view.tab;
    if (b.dataset.by) view.by = b.dataset.by as typeof view.by;
    draw();
  });
  load();
}

/** Your own prices, or another model to price one as. */
function prices(done: () => void) {
  const list: Price[] = custom().map((p) => ({ ...p }));
  const d = dialog(`<header><h2>Custom model prices</h2><button class="icon" data-close title="Close">${I.close}</button></header>
    <p class="none">In US dollars per million tokens. Blank cache prices use the input price. "Price as" borrows another model's price.</p><div class="pricelist"></div>
    <footer><span></span><button data-close>Cancel</button><button class="primary" data-save>Save changes</button></footer>`, "sheet-dialog wide");
  const box = d.el.querySelector<HTMLElement>(".pricelist")!;
  const fields = ["model", "as", "input", "output", "read", "write"] as const;
  const draw = () => {
    box.innerHTML = `<div class="price head">${["Model ID", "Price as", "Input", "Output", "Cache read", "Cache write"].map((h) => `<span>${h}</span>`).join("")}<button class="icon" data-add title="Add a model">${I.plus}</button></div>` +
      (list.map((p, i) => `<div class="price" data-i="${i}">${fields.map((f) => `<input data-f="${f}" spellcheck="false" value="${esc(String(p[f] ?? ""))}" placeholder="${f === "as" ? "Optional" : f === "model" ? "Model ID" : "0.00"}">`).join("")}<button class="icon" data-drop="${i}" title="Remove">${I.close}</button></div>`).join("") || '<p class="none">No custom prices yet.</p>');
  };
  box.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement, p = list[+t.closest<HTMLElement>("[data-i]")!.dataset.i!] as any, f = t.dataset.f!;
    p[f] = f === "model" || f === "as" ? t.value.trim() : t.value.trim() === "" ? null : Math.max(0, +t.value || 0);
  });
  d.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("add" in b.dataset) { list.push({ model: "", as: "", input: 0, output: 0, read: null, write: null }); draw(); }
    if (b.dataset.drop) { list.splice(+b.dataset.drop, 1); draw(); }
    if ("close" in b.dataset) d.close();
    if ("save" in b.dataset) { state.settings.prices = list.filter((p) => p.model).map((p) => ({ ...p, input: p.input ?? 0, output: p.output ?? 0 })); save(); d.close(); done(); }
  });
  draw();
}

export async function spend(credit: string | null) {
  if (!(await confirmBox("Use a saved reset?", "This spends one Codex reset and cannot be undone.", "Use reset"))) return;
  const said = await useReset(credit).catch((e) => String(e));
  checkResets();
  tell("Codex", said);
}

function tell(title: string, text: string) {
  const d = dialog(`<h3>${esc(title)}</h3><p class="none">${esc(text)}</p><div class="row end"><button class="primary" data-ok>OK</button></div>`, "small");
  d.el.querySelector("[data-ok]")!.addEventListener("click", d.close);
}
