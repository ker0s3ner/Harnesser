// How much of each plan is left. Claude reports it while replying; Codex writes it into its session logs.
import { invoke } from "./api";
import { state } from "./state";

export type Window = { label: string; used: number; resets: number };
let codex: any = null;

export async function refreshUsage() {
  codex = await invoke<any>("codex_limits").catch(() => null);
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
  return [];
}

/** When nothing is left: the text to show, otherwise "". */
export function exhausted(provider: string): string {
  const out = windows(provider).filter((w) => w.used >= 0.999);
  if (!out.length) return "";
  const resets = Math.max(...out.map((w) => w.resets));
  if (!resets) return "Out of usage";
  const mins = Math.max(1, Math.round((resets - Date.now() / 1000) / 60));
  return `Out of usage · resets in ${mins < 60 ? mins + " min" : mins < 2880 ? Math.round(mins / 60) + " h" : Math.round(mins / 1440) + " days"}`;
}
