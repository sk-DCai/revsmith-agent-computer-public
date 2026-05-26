// Pure retrieval policy. No I/O, no port calls. The orchestrator in
// `select-memories.ts` composes this with a `MemoryStorePort` to produce the
// context items handed to the prompt builder in Phase 08.
//
// Policy goals (DP-07-d, DP-07-g and Phase 07 working notes):
//   - "Always loaded" budget: cap total characters + item count so we never
//     prompt-dump the memory table.
//   - Structured retrieval: filter by entity + modality on top of whatever the
//     store's `search` returned, and re-sort by the same score the store uses.
//   - Bounded count: the structured retrieval cap (`STRUCTURED_RETRIEVAL_MAX_ITEMS`)
//     is the upper bound on items fetched from the store per turn.

import type {
  MemoryItem,
  MemoryModality,
  MemoryType,
} from "../memory-store-port.js";
import type { MemoryScope } from "../scope.js";

/** Character cap for always-loaded memory context (Phase 07 working notes). */
export const ALWAYS_LOADED_BUDGET_CHARS = 4096;

/** Max items the structured retrieval path may pull from the store. */
export const STRUCTURED_RETRIEVAL_MAX_ITEMS = 12;

/**
 * Mirror of `apps/web/convex/memory.ts::MEMORY_TYPE_WEIGHT`. Higher = more
 * important. Surfaced as a public constant so callers can tune ranking
 * deterministically in tests.
 */
export const MEMORY_TYPE_WEIGHT: Readonly<Record<string, number>> = {
  fact: 3,
  rule: 3,
  preference: 2,
  context: 2,
  procedure: 1,
};

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export interface AlwaysLoadedBudget {
  readonly maxChars: number;
  readonly maxItems: number;
}

export interface StructuredRetrievalRequest {
  readonly scope: MemoryScope;
  readonly query?: string;
  readonly type?: MemoryType;
  readonly entity?: string;
  readonly modality?: MemoryModality;
  readonly limit?: number;
}

export interface MemoryScoringInput {
  readonly item: MemoryItem;
  readonly query: string;
  readonly now: number;
}

function tokensFromQuery(query: string): readonly string[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return [];
  return trimmed.split(/\s+/u).filter((t) => t.length > 0);
}

function haystack(item: MemoryItem): string {
  return [item.content, item.entity ?? "", item.source ?? ""]
    .join(" ")
    .toLowerCase();
}

/**
 * Pure scoring function exposed for tests and the orchestrator. Score equals
 * `typeWeight * 100 + hits - ageDays` where hits counts tokens that appear in
 * the row's content/entity/source haystack.
 */
export function scoreMemory(input: MemoryScoringInput): number {
  const tokens = tokensFromQuery(input.query);
  const text = haystack(input.item);
  const hits = tokens.reduce(
    (acc, token) => acc + (text.includes(token) ? 1 : 0),
    0,
  );
  const typeWeight = MEMORY_TYPE_WEIGHT[input.item.type] ?? 1;
  const ageDays = Math.max(0, (input.now - input.item.updatedAt) / MS_PER_DAY);
  return typeWeight * 100 + hits - ageDays;
}

/**
 * Sort the input by score and truncate to either the char budget or the item
 * budget, whichever is hit first. Input is not mutated. `now` is required so
 * the age penalty in `scoreMemory` actually differentiates fresh from stale
 * items; without a shared `now`, every item scores its own age as zero.
 */
export function enforceAlwaysLoadedBudget(
  items: readonly MemoryItem[],
  budget: AlwaysLoadedBudget,
  now: number,
): readonly MemoryItem[] {
  const sorted = [...items].sort(
    (a, b) =>
      scoreMemory({ item: b, query: "", now }) -
      scoreMemory({ item: a, query: "", now }),
  );
  const out: MemoryItem[] = [];
  let charsUsed = 0;
  for (const row of sorted) {
    if (out.length >= budget.maxItems) break;
    const next = charsUsed + row.content.length;
    if (next > budget.maxChars) break;
    out.push(row);
    charsUsed = next;
  }
  return Object.freeze(out);
}

/**
 * Apply structured filters that `MemoryStorePort.search` does not currently
 * handle (entity, modality), then sort by score using the request's `query`.
 * Input array is not mutated.
 */
export function applyStructuredFilter(
  items: readonly MemoryItem[],
  request: StructuredRetrievalRequest,
): readonly MemoryItem[] {
  const filtered = items.filter((item) => {
    if (request.type && item.type !== request.type) return false;
    if (request.entity && item.entity !== request.entity) return false;
    if (request.modality && item.modality !== request.modality) return false;
    return true;
  });
  const query = request.query ?? "";
  const now = filtered.reduce((acc, row) => Math.max(acc, row.updatedAt), 0);
  const sorted = [...filtered].sort(
    (a, b) =>
      scoreMemory({ item: b, query, now }) -
      scoreMemory({ item: a, query, now }),
  );
  if (typeof request.limit === "number") {
    return Object.freeze(sorted.slice(0, request.limit));
  }
  return Object.freeze(sorted);
}
