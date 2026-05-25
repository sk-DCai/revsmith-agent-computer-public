// Phase 03: implement Convex-backed MemoryStorePort at packages/convex/src/memory/...
//
// Durable memory contract. Phase 07 ships an in-memory adapter for tests and
// policy work; the Convex implementation lands in Phase 03 against this same
// port. Schemas mirror `apps/web/convex/memory.ts` field shapes so Phase 03 can
// preserve durable rows verbatim.
//
// `MemoryItemDraftSchema` is consumed by Chunk 5 (write/supersede policy); the
// port declares it here so the interface is complete and adapters can validate
// inputs uniformly.

import { z } from "zod";
import type { MemoryScope } from "./scope.js";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const MEMORY_TYPE_VALUES = [
  "fact",
  "preference",
  "procedure",
  "rule",
  "context",
] as const;

export const MemoryTypeSchema = z.enum(MEMORY_TYPE_VALUES);
export type MemoryType = z.infer<typeof MemoryTypeSchema>;

export const MEMORY_MODALITY_VALUES = [
  "fact",
  "decision",
  "hypothesis",
  "preference",
  "question",
  "opinion",
] as const;

export const MemoryModalitySchema = z.enum(MEMORY_MODALITY_VALUES);
export type MemoryModality = z.infer<typeof MemoryModalitySchema>;

export const MEMORY_WRITTEN_BY_VALUES = ["user", "agent"] as const;

export const MemoryWrittenBySchema = z.enum(MEMORY_WRITTEN_BY_VALUES);
export type MemoryWrittenBy = z.infer<typeof MemoryWrittenBySchema>;

export const MEMORY_CATEGORY_VALUES = [
  "business",
  "preferences",
  "people",
] as const;

export const MemoryCategorySchema = z
  .enum(MEMORY_CATEGORY_VALUES)
  .nullable();
export type MemoryCategory = z.infer<typeof MemoryCategorySchema>;

// ---------------------------------------------------------------------------
// MemoryItem
// ---------------------------------------------------------------------------

const Timestamp = z.number().int().nonnegative();
const NullableTimestamp = Timestamp.nullable();
const NullableString = z.string().nullable();

/**
 * Durable memory row. Field shape mirrors the DTO in
 * `apps/web/convex/memory.ts` so Phase 03 can preserve rows without rewrites.
 */
export const MemoryItemSchema = z.object({
  id: z.string().min(1),
  orgId: z.string().min(1),
  employeeId: z.string().min(1),
  type: MemoryTypeSchema,
  category: MemoryCategorySchema,
  content: z.string(),
  source: NullableString,
  confidence: z.number().min(0).max(1),
  isActive: z.boolean(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  entity: NullableString,
  modality: MemoryModalitySchema,
  writtenBy: MemoryWrittenBySchema,
  sourceConversationId: NullableString,
  pinnedByUser: z.boolean(),
  pinnedAt: NullableTimestamp,
  lastConfirmedAt: Timestamp,
  supersededAt: NullableTimestamp,
  supersededBy: NullableString,
});

export type MemoryItem = z.infer<typeof MemoryItemSchema>;

/**
 * Draft used by the write/supersede policy in Chunk 5. The store assigns id
 * and the timestamps marked here; callers supply provenance and content.
 */
export const MemoryItemDraftSchema = MemoryItemSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  lastConfirmedAt: true,
  supersededAt: true,
  supersededBy: true,
});

export type MemoryItemDraft = z.infer<typeof MemoryItemDraftSchema>;

// ---------------------------------------------------------------------------
// Search params
// ---------------------------------------------------------------------------

/**
 * Search parameters mirror `apps/web/convex/memory.ts::searchMemory`:
 *   - empty `query` returns the most recent rows (no token scoring)
 *   - `type` is an optional filter
 *   - `limit` defaults to 10 and is capped at 50
 */
export const MemorySearchParamsSchema = z.object({
  query: z.string().default(""),
  type: MemoryTypeSchema.nullable().optional(),
  limit: z.number().int().positive().max(50).optional(),
});

export type MemorySearchParams = z.infer<typeof MemorySearchParamsSchema>;

// ---------------------------------------------------------------------------
// Port
// ---------------------------------------------------------------------------

export interface ListByScopeOptions {
  readonly activeOnly?: boolean;
  readonly limit?: number;
}

export interface SupersedeResult {
  readonly superseded: MemoryItem;
  readonly replacement: MemoryItem;
}

/**
 * Durable port for memory persistence. Phase 03 owns the Convex-backed
 * implementation. Phase 07 ships only the in-memory adapter
 * (`in-memory-memory-store.ts`).
 */
export interface MemoryStorePort {
  // Read ---------------------------------------------------------------------
  getById(id: string): Promise<MemoryItem | null>;
  listByScope(
    scope: MemoryScope,
    opts?: ListByScopeOptions,
  ): Promise<readonly MemoryItem[]>;
  search(
    scope: MemoryScope,
    params: MemorySearchParams,
  ): Promise<readonly MemoryItem[]>;

  // Write --------------------------------------------------------------------
  write(item: MemoryItemDraft): Promise<MemoryItem>;
  supersede(
    id: string,
    replacement: MemoryItemDraft,
  ): Promise<SupersedeResult>;
  setActive(id: string, isActive: boolean): Promise<MemoryItem>;
  setPinned(
    id: string,
    pinnedByUser: boolean,
    now: number,
  ): Promise<MemoryItem>;
}
