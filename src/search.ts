/** Keyword search helpers: no index, no embeddings, no network. */

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENCY_HALF_LIFE_DAYS = 30;
const RELEVANCE_WEIGHT = 0.8;
const RECENCY_WEIGHT = 0.2;

/** Lowercases, strips accents and splits into unique words ("Café" -> "cafe"). */
export function words(input: string): string[] {
  const plain = input.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return [...new Set(plain.match(/[\p{L}\p{N}]+/gu) ?? [])];
}

export interface Searchable {
  text: string;
  tags: string[];
  importance: number;
  updated_at: string;
}

/** 1 for a whole-word match, 0.5 for a partial match ("deploy" in "deployment"). */
function matchStrength(term: string, candidateWords: Set<string>): number {
  if (candidateWords.has(term)) return 1;
  if (term.length < 3) return 0;
  for (const word of candidateWords) if (word.includes(term)) return 0.5;
  return 0;
}

/**
 * Ranks items by 80% keyword relevance and 20% recency.
 * Rare words count more than common ones, so "the" cannot outrank "espresso".
 * Items that match no query word are dropped. Equal scores fall back to importance.
 */
export function rank<T extends Searchable>(
  items: T[],
  query: string,
  now = Date.now(),
): Array<T & { score: number }> {
  const terms = words(query);
  const matches = items.map((item) => {
    const candidateWords = new Set(words([item.text, ...item.tags].join(" ")));
    return terms.map((term) => matchStrength(term, candidateWords));
  });
  const weights = terms.map((_, t) => {
    const frequency = matches.filter((strengths) => strengths[t] > 0).length;
    return Math.log(1 + items.length / Math.max(frequency, 1));
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);

  return items
    .flatMap((item, i) => {
      const matched = matches[i].reduce((sum, strength, t) => sum + strength * weights[t], 0);
      if (matched === 0) return [];
      const ageDays = Math.max(0, now - Date.parse(item.updated_at)) / DAY_MS;
      const recency = 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);
      const score = RELEVANCE_WEIGHT * (matched / totalWeight) + RECENCY_WEIGHT * recency;
      return [{ ...item, score: Number(score.toFixed(3)) }];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.importance - a.importance ||
        b.updated_at.localeCompare(a.updated_at),
    );
}
