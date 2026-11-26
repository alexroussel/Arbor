/**
 * Small fuzzy matcher: every query character must appear in order. Scores reward
 * consecutive runs, word-boundary hits and early matches. Returns matched indices for
 * highlighting.
 */
export interface FuzzyMatch {
  score: number;
  indices: number[];
}

const BOUNDARY = /[\s/\\_\-.]/;

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, indices: [] };
  const t = text.toLowerCase();

  // Exact substring gets a strong bonus and contiguous indices.
  const sub = t.indexOf(q);
  if (sub >= 0) {
    const atBoundary = sub === 0 || BOUNDARY.test(t[sub - 1] ?? "");
    return {
      score: 1000 - sub + (atBoundary ? 200 : 0) + q.length * 10,
      indices: Array.from({ length: q.length }, (_, i) => sub + i),
    };
  }

  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === ch) {
        found = ti;
        ti++;
        break;
      }
      ti++;
    }
    if (found < 0) return null;
    score += 10;
    if (found === prev + 1) score += 15;
    if (found === 0 || BOUNDARY.test(t[found - 1] ?? "")) score += 20;
    score -= Math.min(found, 30) * 0.5;
    indices.push(found);
    prev = found;
  }
  return { score, indices };
}

/** Filters and sorts `items` by the best match over the given fields. */
export function fuzzyFilter<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => string[],
): { item: T; match: FuzzyMatch; field: number }[] {
  if (!query.trim())
    return items.map((item) => ({ item, match: { score: 0, indices: [] }, field: 0 }));
  const out: { item: T; match: FuzzyMatch; field: number }[] = [];
  for (const item of items) {
    let best: { match: FuzzyMatch; field: number } | null = null;
    fields(item).forEach((value, field) => {
      const m = fuzzyMatch(query, value);
      // Primary field (index 0) is preferred on ties.
      if (m && (!best || m.score - field * 50 > best.match.score - best.field * 50)) {
        best = { match: m, field };
      }
    });
    if (best) out.push({ item, ...(best as { match: FuzzyMatch; field: number }) });
  }
  return out.sort((a, b) => b.match.score - b.field * 50 - (a.match.score - a.field * 50));
}
