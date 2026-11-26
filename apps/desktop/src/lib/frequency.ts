/**
 * Remembers how often palette entries are used, to rank frequent ones first. Kept in this
 * browser profile only; reading or writing may fail (private mode), which just disables ranking.
 */
const KEY = "arbor-palette-usage";

type Usage = Record<string, { count: number; last: number }>;

function load(): Usage {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Usage;
  } catch {
    return {};
  }
}

export function recordUse(id: string, now = Date.now()) {
  const usage = load();
  const entry = usage[id] ?? { count: 0, last: 0 };
  usage[id] = { count: entry.count + 1, last: now };
  try {
    localStorage.setItem(KEY, JSON.stringify(usage));
  } catch {
    // Ranking is a convenience; ignore storage failures.
  }
}

/** Frequency score with a one-week half-life, 0 for never used. */
export function usageScore(id: string, usage: Usage = load(), now = Date.now()): number {
  const entry = usage[id];
  if (!entry) return 0;
  const ageDays = (now - entry.last) / 86_400_000;
  return entry.count * Math.pow(0.5, ageDays / 7);
}

export function loadUsage(): Usage {
  return load();
}
