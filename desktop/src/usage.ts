// How much of each plan is left, and saved resets. Claude reports its limits while replying;
// Codex's app server is asked directly, with its session logs as the fallback.
import { invoke, uid } from "./api";
import { env, state } from "./state";

export type Window = { label: string; used: number; resets: number };
export type Reset = { id: string; title: string | null; description: string | null; expiresAt: number | null; status: string };
let codex: any = null;
/** Saved Codex resets: how many, and their details when the service sends them. */
export const resets = { count: 0, list: [] as Reset[] };

export async function refreshUsage(force = false) {
  await Promise.all([refreshCodex(), planUsage(force)]);
}

let asked = 0, asking: Promise<unknown> | null = null;
let antigravity: Window[] = [];
/** Claude and Antigravity both answer `/usage` without spending anything. It takes seconds, so not too often. */
function planUsage(force: boolean) {
  if (asking) return asking;
  if (!force && Date.now() - asked < 60_000) return Promise.resolve();
  const run = (bin: string, args: string[]) => (env.bins.includes(bin) ? invoke<string>("proc_capture", { bin, args }).catch(() => "") : Promise.resolve(""));
  return (asking = Promise.all([
    run("claude", ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config"]).then((out) => {
      for (const [key, w] of Object.entries(claudeLimits(parse(out)?.result ?? ""))) state.limits[key] = w;
    }),
    run("agy", ["--output-format", "json", "--print-timeout", "30s", "-p", "/usage"]).then((out) => {
      const groups = parse(out)?.command?.data?.groups;
      if (groups) antigravity = groups.flatMap((g: any) => (g.buckets ?? []).map((b: any): Window => (
        { label: b.window === "weekly" ? "week" : "session", used: 1 - Number(b.remaining_fraction ?? 1), resets: Math.round(Date.parse(b.reset_time) / 1000) || 0 })));
    }),
  ]).finally(() => { asked = Date.now(); asking = null; }));
}
const parse = (s: string): any => { try { return JSON.parse(s); } catch { return null; } };

/** "Current session: 6% used · … · resets Dec 24 at 2:40pm (Europe/Vilnius)", in this computer's time. */
export function claudeLimits(text: string, now = new Date()) {
  const found: Record<string, { utilization: number; resetsAt: number }> = {};
  for (const line of text.split("\n")) {
    const m = /^Current (session|week(?: \(all models\))?): (\d+)% used(?:.*?resets (?:(\w{3}) (\d+) at )?(\d+)(?::(\d+))?(am|pm))?/.exec(line);
    if (!m) continue;
    const [, which, used, month, day, hour, minute, half] = m;
    let resetsAt = 0;
    if (hour) {
      const at = new Date(now);
      if (month) at.setMonth("JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(month) / 3, +day);
      at.setHours((+hour % 12) + (half === "pm" ? 12 : 0), +(minute ?? 0), 0, 0);
      // a time with no date is the next one; a date well behind us is in the new year
      if (!month && at < now) at.setDate(at.getDate() + 1);
      if (month && +now - +at > 86_400_000) at.setFullYear(at.getFullYear() + 1);
      resetsAt = Math.round(+at / 1000);
    }
    found[which === "session" ? "five_hour" : "seven_day"] = { utilization: +used / 100, resetsAt };
  }
  return found;
}

export async function refreshCodex() {
  const live = env.bins.includes("codex") ? await invoke<any>("codex_account").catch(() => null) : null;
  if (!live?.rateLimits) { codex = await invoke<any>("codex_limits").catch(() => null); return; }
  const window = (w: any) => w && { used_percent: w.usedPercent, resets_at: w.resetsAt };
  codex = { primary: window(live.rateLimits.primary), secondary: window(live.rateLimits.secondary) };
  resets.count = Number(live.rateLimitResetCredits?.availableCount ?? 0);
  resets.list = (live.rateLimitResetCredits?.credits ?? []).filter((c: Reset) => c.status === "available");
}

/** Spends one saved Codex reset and says what happened. */
export async function useReset(credit: string | null): Promise<string> {
  const outcome = await invoke<string>("codex_reset", { credit, key: `harnesser-${uid()}-${Date.now()}` });
  await refreshCodex();
  return outcome === "reset" ? "Your Codex limits were reset."
    : outcome === "nothingToReset" ? "Nothing needs resetting right now, so the reset was kept."
    : outcome === "noCredit" ? "There is no saved reset to use."
    : outcome === "alreadyRedeemed" ? "That reset was already used." : `Codex answered: ${outcome}`;
}

const spentSoFar = (used: number, resets: number) => (resets && resets < Date.now() / 1000 ? 0 : Math.min(1, used));

export function windows(provider: string): Window[] {
  if (provider === "claude") {
    return ([["five_hour", "session"], ["seven_day", "week"]] as const).flatMap(([key, label]) => {
      const w = state.limits[key];
      if (!w) return [];
      const raw = w.utilization ?? 0;
      return [{ label, used: spentSoFar(raw > 1 ? raw / 100 : raw, w.resetsAt ?? 0), resets: w.resetsAt ?? 0 }];
    });
  }
  if (provider === "codex") {
    return ([["primary", "session"], ["secondary", "week"]] as const).flatMap(([key, label]) => {
      const w = codex?.[key];
      if (w?.used_percent == null) return [];
      return [{ label, used: spentSoFar(w.used_percent / 100, w.resets_at ?? 0), resets: w.resets_at ?? 0 }];
    });
  }
  if (provider === "antigravity") return antigravity.map((w) => ({ ...w, used: spentSoFar(w.used, w.resets) }));
  return [];
}

export function until(at: number): string {
  const mins = Math.max(1, Math.round((at - Date.now() / 1000) / 60));
  return mins < 60 ? mins + " min" : mins < 2880 ? Math.round(mins / 60) + " h" : Math.round(mins / 1440) + " days";
}

/** When nothing is left: the text to show, otherwise "". */
export function exhausted(provider: string): string {
  const out = windows(provider).filter((w) => w.used >= 0.999);
  if (!out.length) return "";
  const at = Math.max(...out.map((w) => w.resets));
  return at ? `Out of usage · resets in ${until(at)}` : "Out of usage";
}
