// Telling a spent plan apart from any other failure.
const LIMIT = /(usage|rate|session|weekly|daily) limit|limit (reached|exceeded)|hit (your|the) [\w -]{0,20}limit|out of (usage|credits?|quota)|quota (exceeded|exhausted|reached)|(exceeded|reached) your [\w ]{0,20}quota|insufficient (credits?|balance|quota)|resource[_ ]?(has been )?exhausted|too many requests|\b429\b|usage credits/i;
export const isLimit = (error: string) => LIMIT.test(error);

export type Candidate = { key: string; local: boolean; spent: boolean; left: number };

/** Who takes over: the subscription with the most left, then a local model if that is allowed. */
export function pickNext(all: Candidate[], tried: Set<string>, localFallback: boolean): string {
  const free = all.filter((c) => !tried.has(c.key) && !c.spent);
  const cloud = free.filter((c) => !c.local).sort((a, b) => b.left - a.left); // stable: ties keep the given order
  return (cloud[0] ?? (localFallback ? free.find((c) => c.local) : undefined))?.key ?? "";
}
