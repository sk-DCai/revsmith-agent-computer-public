// P4 — Reciprocal Rank Fusion (RRF), canonical policy home.
//
// memory policy is agent-core's (repo-architecture.md). This is the canonical
// N-stream RRF fuser used by the recall caller + the post-fusion weighting pass
// and exercised directly in tests. The Convex recall action ships a minimal
// data-plane copy (`packages/convex/convex/_lib/rrf.ts`) so it can return fused
// candidates without importing agent-core; this module is the source of truth
// for the algorithm and is what every *policy* decision builds on.
//
// Designed for N streams. P4 ships lexical + vector + a stubbed graph slot
// (P7), but `fuse` accepts any number of streams.

/** Standard RRF damping constant. */
export const RRF_K = 60;

/** One ranked stream: candidate ids best-first (index 0 = rank 0 = best). */
export interface RankedStream {
  readonly ids: readonly string[];
}

export interface FusedRank {
  readonly id: string;
  readonly score: number;
}

/**
 * Fuse N ranked streams via RRF:
 *   `score(id) = Σ_i 1 / (RRF_K + rank_i)`
 * over each stream `i` that contains `id` (rank is 0-based).
 *
 * Adaptive renormalization is implicit: an empty stream contributes nothing, so
 * the score is automatically normalized over the streams that actually
 * returned — there is no separate weight to rebalance. A stream that returns
 * results raises the ceiling for ids it ranks; an absent stream simply doesn't.
 *
 * Cold-start guard (LOCKED): if every stream is empty, returns `[]`. There is
 * never a divide-by-zero or NaN on a fresh, memory-less deploy — the only
 * division is `1 / (RRF_K + rank)` with `RRF_K >= 1`, and it only runs for ids
 * that actually appeared in some stream.
 *
 * Ties are broken by first-seen order (across streams, then rank) for
 * deterministic output.
 */
export function fuse(streams: readonly RankedStream[]): readonly FusedRank[] {
  const scores = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;

  for (const stream of streams) {
    stream.ids.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank));
      if (!firstSeen.has(id)) {
        firstSeen.set(id, order);
        order += 1;
      }
    });
  }

  // All-empty cold start → [] (no division ever executed).
  if (scores.size === 0) return Object.freeze([]);

  const fused = [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0);
    });
  return Object.freeze(fused);
}
