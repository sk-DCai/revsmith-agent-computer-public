// P4 — post-fusion weighting + budget (the product-policy half of recall).
//
// Data-plane vs policy split (LOCKED): the Convex recall action returns
// RRF-fused candidate rows + raw signals (type, pinned, facets, timestamps).
// This module owns the *product policy*: the locked post-fusion weight table,
// the pin floor (guaranteed inclusion), and the diversify + budget caps. It
// never touches Convex — it operates on plain candidate records, so tuning a
// weight never requires a schema/function push.
//
// Weight table (LOCKED, memory-and-tasks.md "Post-fusion adjustments"):
//   - pin floor: guaranteed inclusion, top of result set
//   - × MEMORY_TYPE_WEIGHT[type]   (rule/fact = 3, preference/context = 2, procedure = 1)
//   - workspace match  × 1.5
//   - channel match    × 1.3
//   - app match        × 1.3 per matching app facet
//   - supersession terminal × 1.5 (memory not superseded)
//   - last-confirmed boost  × 1.2 (lastConfirmedAt within 30 days)
//   - recency-of-access boost × 1.1 (accessed in last 7 days)
//
// Access fields land in P7/§Phase 6 — the recency hook is wired here but no-ops
// when `lastAccessedAt` is absent.

import {
  ALWAYS_LOADED_BUDGET_CHARS,
  MEMORY_TYPE_WEIGHT,
  STRUCTURED_RETRIEVAL_MAX_ITEMS,
} from "./retrieval-policy.js";
import type { MemoryType } from "../memory-store-port.js";

// Re-export the shared budget constants so callers can import them from the
// weighting module without reaching back into `retrieval-policy`.
export {
  ALWAYS_LOADED_BUDGET_CHARS,
  STRUCTURED_RETRIEVAL_MAX_ITEMS,
} from "./retrieval-policy.js";

// Locked post-fusion multipliers — named constants so tests pin the values.
export const WORKSPACE_MATCH_WEIGHT = 1.5;
export const CHANNEL_MATCH_WEIGHT = 1.3;
export const APP_MATCH_WEIGHT = 1.3;
export const SUPERSESSION_TERMINAL_WEIGHT = 1.5;
export const LAST_CONFIRMED_WEIGHT = 1.2;
export const RECENCY_ACCESS_WEIGHT = 1.1;

const MS_PER_DAY = 1000 * 60 * 60 * 24;
export const LAST_CONFIRMED_WINDOW_DAYS = 30;
export const RECENCY_ACCESS_WINDOW_DAYS = 7;

// Diversify + budget caps (LOCKED).
export const MAX_PER_SOURCE_CONVERSATION = 3;

/**
 * A fused candidate as returned by the Convex recall data plane: the RRF score
 * plus the raw signals the weight table needs. `appFacets`/`lastAccessedAt` are
 * forward-compat hooks (P7) — they no-op when absent.
 */
export interface FusedCandidate {
  readonly id: string;
  readonly content: string;
  readonly type: MemoryType;
  readonly pinnedByUser: boolean;
  readonly rrfScore: number;
  readonly workspaceId?: string | null;
  readonly channel?: string | null;
  readonly appFacets?: readonly string[];
  readonly sourceConversationId?: string | null;
  readonly supersededAt?: number | null;
  readonly lastConfirmedAt?: number | null;
  readonly lastAccessedAt?: number | null;
}

/** Query-time scope the boosts compare against. */
export interface RecallContext {
  readonly workspaceId?: string | null;
  readonly channel?: string | null;
  readonly apps?: readonly string[];
  /** Injected for testability; defaults to `Date.now()`. */
  readonly now?: number;
}

export interface WeightedCandidate extends FusedCandidate {
  /** Post-fusion product-policy score (rrfScore × weight stack). */
  readonly weightedScore: number;
}

/**
 * Apply the locked post-fusion weight table to one candidate. Pure; returns the
 * multiplied score. Pin floor is handled separately at selection time (pinned
 * rows are force-included regardless of score), but pinned rows still get their
 * weighted score computed so ordering among pinned rows is stable.
 */
export function weightCandidate(
  candidate: FusedCandidate,
  context: RecallContext,
): number {
  const now = context.now ?? Date.now();
  let score = candidate.rrfScore;

  // × type weight (rule/fact = 3, preference/context = 2, procedure = 1).
  score *= MEMORY_TYPE_WEIGHT[candidate.type] ?? 1;

  // × workspace match.
  if (
    context.workspaceId != null &&
    candidate.workspaceId != null &&
    candidate.workspaceId === context.workspaceId
  ) {
    score *= WORKSPACE_MATCH_WEIGHT;
  }

  // × channel match.
  if (
    context.channel != null &&
    candidate.channel != null &&
    candidate.channel === context.channel
  ) {
    score *= CHANNEL_MATCH_WEIGHT;
  }

  // × app match (per matching app facet). Hook for P7 app facets.
  if (context.apps && context.apps.length > 0 && candidate.appFacets) {
    const queryApps = new Set(context.apps);
    for (const app of candidate.appFacets) {
      if (queryApps.has(app)) score *= APP_MATCH_WEIGHT;
    }
  }

  // × supersession-terminal (memory not superseded).
  if (candidate.supersededAt == null) {
    score *= SUPERSESSION_TERMINAL_WEIGHT;
  }

  // × last-confirmed (within 30 days).
  if (candidate.lastConfirmedAt != null) {
    const ageDays = (now - candidate.lastConfirmedAt) / MS_PER_DAY;
    if (ageDays >= 0 && ageDays <= LAST_CONFIRMED_WINDOW_DAYS) {
      score *= LAST_CONFIRMED_WEIGHT;
    }
  }

  // × recency-of-access (within 7 days). P7 hook — no-ops if access not tracked.
  if (candidate.lastAccessedAt != null) {
    const ageDays = (now - candidate.lastAccessedAt) / MS_PER_DAY;
    if (ageDays >= 0 && ageDays <= RECENCY_ACCESS_WINDOW_DAYS) {
      score *= RECENCY_ACCESS_WEIGHT;
    }
  }

  return score;
}

export interface SelectOptions {
  readonly maxItems?: number;
  readonly maxChars?: number;
  readonly maxPerSourceConversation?: number;
}

/**
 * Full post-fusion selection:
 *   1. weight every candidate via the locked table,
 *   2. pin floor — pinned rows are guaranteed inclusion, placed FIRST,
 *   3. diversify — at most `maxPerSourceConversation` per source conversation,
 *   4. budget — cap total items (`STRUCTURED_RETRIEVAL_MAX_ITEMS`) and total
 *      characters (`ALWAYS_LOADED_BUDGET_CHARS`); pinned counted first.
 *
 * Input is not mutated. Pinned rows bypass the diversify cap (a user pin is an
 * explicit signal) but still count against the char/item budget.
 */
export function selectWeightedCandidates(
  candidates: readonly FusedCandidate[],
  context: RecallContext,
  options: SelectOptions = {},
): readonly WeightedCandidate[] {
  const maxItems = options.maxItems ?? STRUCTURED_RETRIEVAL_MAX_ITEMS;
  const maxChars = options.maxChars ?? ALWAYS_LOADED_BUDGET_CHARS;
  const maxPerConv =
    options.maxPerSourceConversation ?? MAX_PER_SOURCE_CONVERSATION;

  const weighted: WeightedCandidate[] = candidates.map((c) => ({
    ...c,
    weightedScore: weightCandidate(c, context),
  }));

  const pinned = weighted
    .filter((c) => c.pinnedByUser)
    .sort((a, b) => b.weightedScore - a.weightedScore);
  const rest = weighted
    .filter((c) => !c.pinnedByUser)
    .sort((a, b) => b.weightedScore - a.weightedScore);

  const out: WeightedCandidate[] = [];
  const perConv = new Map<string, number>();
  let charsUsed = 0;

  const tryPush = (candidate: WeightedCandidate, enforceDiversify: boolean): void => {
    if (out.length >= maxItems) return;
    if (enforceDiversify && candidate.sourceConversationId) {
      const used = perConv.get(candidate.sourceConversationId) ?? 0;
      if (used >= maxPerConv) return;
    }
    const nextChars = charsUsed + candidate.content.length;
    // Always admit at least one item even if it alone exceeds the char budget,
    // so a single long pinned memory is never silently dropped.
    if (out.length > 0 && nextChars > maxChars) return;
    out.push(candidate);
    charsUsed = nextChars;
    if (candidate.sourceConversationId) {
      perConv.set(
        candidate.sourceConversationId,
        (perConv.get(candidate.sourceConversationId) ?? 0) + 1,
      );
    }
  };

  // Pinned first (floor): force-included, bypass diversify, still budget-counted.
  for (const candidate of pinned) tryPush(candidate, false);
  // Non-pinned fill by weighted rank, honoring diversify + remaining budget.
  for (const candidate of rest) tryPush(candidate, true);

  return Object.freeze(out);
}
