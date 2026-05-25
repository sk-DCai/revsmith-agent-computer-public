// Phase 03: implement Convex-backed adapter at packages/convex/src/memory/...
//
// In-memory implementation of `MemoryStorePort`. Used by tests and policy work
// in Phase 07 before the Convex extraction lands in Phase 03. Every seed and
// write goes through the relevant Zod schema so we cannot stage rows the
// Phase 03 implementation would reject.
//
// `listByScope` honors the natural keys of the current `apps/web/convex/memory.ts`
// table (`orgId`, `employeeId`). Scopes the schema does not yet key on
// (`user`, `project`, `channel`, `conversation`, `task`, `employeeDigests`)
// fall back to `orgId` filtering as a placeholder — Phase 03 will add the
// extra columns + indexes to make those scopes precise.

import {
  MemoryItemDraftSchema,
  MemoryItemSchema,
  MemorySearchParamsSchema,
  type MemoryItem,
  type MemoryItemDraft,
  type MemorySearchParams,
  type MemoryStorePort,
  type ListByScopeOptions,
  type SupersedeResult,
} from "./memory-store-port.js";
import type { MemoryScope } from "./scope.js";

/**
 * Mirror of the weight table in `apps/web/convex/memory.ts`. Kept private to
 * the adapter; the retrieval policy module owns the canonical export.
 */
const MEMORY_TYPE_WEIGHT: Readonly<Record<string, number>> = {
  fact: 3,
  rule: 3,
  preference: 2,
  context: 2,
  procedure: 1,
};

const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 50;
const MS_PER_DAY = 1000 * 60 * 60 * 24;

export interface InMemoryMemoryStoreOptions {
  /** Deterministic clock injection for tests. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Deterministic id source for tests. Defaults to a counter+now suffix. */
  readonly idFactory?: () => string;
}

/**
 * Build a fresh in-memory `MemoryStorePort`. Seed rows are validated through
 * {@link MemoryItemSchema}; invalid input throws synchronously.
 */
export function createInMemoryMemoryStore(
  seed?: readonly MemoryItem[],
  options?: InMemoryMemoryStoreOptions,
): MemoryStorePort {
  const items = new Map<string, MemoryItem>();
  const now = options?.now ?? (() => Date.now());

  let counter = 0;
  const defaultIdFactory = (): string => {
    counter += 1;
    return `mem-${now()}-${counter}`;
  };
  const idFactory = options?.idFactory ?? defaultIdFactory;

  if (seed) {
    for (const row of seed) {
      const parsed = MemoryItemSchema.parse(row);
      if (items.has(parsed.id)) {
        throw new Error(
          `createInMemoryMemoryStore: duplicate seed id ${parsed.id}`,
        );
      }
      items.set(parsed.id, parsed);
    }
  }

  function tokensFromQuery(query: string): readonly string[] {
    const trimmed = query.trim().toLowerCase();
    if (trimmed.length === 0) return [];
    return trimmed.split(/\s+/u).filter((t) => t.length > 0);
  }

  function matchesScope(row: MemoryItem, scope: MemoryScope): boolean {
    if (row.orgId !== scope.orgId) return false;
    switch (scope.kind) {
      case "org":
        return true;
      case "employee":
      case "employeeDigests":
        return row.employeeId === scope.employeeId;
      // Phase 03 placeholder: the current memory schema has no columns for
      // these scopes, so we filter on orgId only. Phase 03 will add the
      // missing keys (userId, projectId, etc.) and tighten this branch.
      case "user":
      case "project":
      case "channel":
      case "conversation":
      case "task":
        return true;
    }
  }

  function scoreRow(
    row: MemoryItem,
    tokens: readonly string[],
    nowMs: number,
  ): number {
    const haystack = [
      row.content,
      row.entity ?? "",
      row.source ?? "",
    ]
      .join(" ")
      .toLowerCase();
    const hits = tokens.reduce(
      (acc, token) => acc + (haystack.includes(token) ? 1 : 0),
      0,
    );
    const typeWeight = MEMORY_TYPE_WEIGHT[row.type] ?? 1;
    const ageDays = Math.max(0, (nowMs - row.updatedAt) / MS_PER_DAY);
    return typeWeight * 100 + hits - ageDays;
  }

  function tokensMatch(row: MemoryItem, tokens: readonly string[]): boolean {
    if (tokens.length === 0) return true;
    const haystack = [
      row.content,
      row.entity ?? "",
      row.source ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  }

  return {
    async getById(id) {
      return items.get(id) ?? null;
    },

    async listByScope(scope, opts?: ListByScopeOptions) {
      const activeOnly = opts?.activeOnly ?? true;
      const limit = opts?.limit;

      const out: MemoryItem[] = [];
      for (const row of items.values()) {
        if (!matchesScope(row, scope)) continue;
        if (row.supersededAt !== null) continue;
        if (activeOnly && !row.isActive) continue;
        out.push(row);
      }
      out.sort((a, b) => b.updatedAt - a.updatedAt);
      const sliced = typeof limit === "number" ? out.slice(0, limit) : out;
      return Object.freeze(sliced);
    },

    async search(scope, paramsInput: MemorySearchParams) {
      const params = MemorySearchParamsSchema.parse(paramsInput);
      const limit = Math.min(
        params.limit ?? DEFAULT_SEARCH_LIMIT,
        MAX_SEARCH_LIMIT,
      );
      const typeFilter = params.type ?? null;
      const tokens = tokensFromQuery(params.query);
      const nowMs = now();

      const candidates: MemoryItem[] = [];
      for (const row of items.values()) {
        if (!matchesScope(row, scope)) continue;
        if (row.supersededAt !== null) continue;
        if (!row.isActive) continue;
        if (typeFilter !== null && row.type !== typeFilter) continue;
        if (!tokensMatch(row, tokens)) continue;
        candidates.push(row);
      }

      if (tokens.length === 0) {
        candidates.sort((a, b) => b.updatedAt - a.updatedAt);
      } else {
        candidates.sort(
          (a, b) => scoreRow(b, tokens, nowMs) - scoreRow(a, tokens, nowMs),
        );
      }

      return Object.freeze(candidates.slice(0, limit));
    },

    async write(draft: MemoryItemDraft) {
      const parsed = MemoryItemDraftSchema.parse(draft);
      const nowMs = now();
      const id = idFactory();
      if (items.has(id)) {
        throw new Error(`in-memory-memory-store: id collision on ${id}`);
      }
      const row: MemoryItem = {
        ...parsed,
        id,
        createdAt: nowMs,
        updatedAt: nowMs,
        lastConfirmedAt: nowMs,
        supersededAt: null,
        supersededBy: null,
      };
      const validated = MemoryItemSchema.parse(row);
      items.set(id, validated);
      return validated;
    },

    async supersede(id, replacementDraft) {
      const existing = items.get(id);
      if (!existing) {
        throw new Error(`supersede: memory item not found: ${id}`);
      }
      const parsed = MemoryItemDraftSchema.parse(replacementDraft);
      const nowMs = now();
      const newId = idFactory();
      if (items.has(newId)) {
        throw new Error(`in-memory-memory-store: id collision on ${newId}`);
      }
      const replacement: MemoryItem = MemoryItemSchema.parse({
        ...parsed,
        id: newId,
        createdAt: nowMs,
        updatedAt: nowMs,
        lastConfirmedAt: nowMs,
        supersededAt: null,
        supersededBy: null,
      });
      const superseded: MemoryItem = {
        ...existing,
        isActive: false,
        updatedAt: nowMs,
        supersededAt: nowMs,
        supersededBy: newId,
      };
      items.set(existing.id, superseded);
      items.set(replacement.id, replacement);
      return { superseded, replacement } satisfies SupersedeResult;
    },

    async setActive(id, isActive) {
      const existing = items.get(id);
      if (!existing) {
        throw new Error(`setActive: memory item not found: ${id}`);
      }
      const next: MemoryItem = {
        ...existing,
        isActive,
        updatedAt: now(),
      };
      items.set(id, next);
      return next;
    },

    async setPinned(id, pinnedByUser, nowMs) {
      const existing = items.get(id);
      if (!existing) {
        throw new Error(`setPinned: memory item not found: ${id}`);
      }
      const next: MemoryItem = {
        ...existing,
        pinnedByUser,
        pinnedAt: pinnedByUser ? nowMs : null,
        updatedAt: nowMs,
      };
      items.set(id, next);
      return next;
    },
  };
}
