// LocalSyncStore port (P3 — mutable-entity delta sync).
//
// The desktop renders every tab from SQLite (contract §3). For MUTABLE entities
// (tasks, approvals, schedules) that originate elsewhere — cloud channel workers
// (WhatsApp/Slack) or other devices — the Convex sync mirrors finalized rows
// into local SQLite via this port (contract §5, the second SQLite writer).
//
// This is the *one genuinely new build* (contract §10): unlike insert-only
// messages, mutable rows need a server-assigned monotonic `rev`, last-write
// resolved by `rev` (the server derives it from Convex server time — clients
// are NOT trusted), and tombstones (`deletedAt`) so deletes propagate on pull.
//
// The SQLite adapter lives in `./sqlite/sqlite-sync-store.ts`. Contract notes:
//   - R9 (validation at the seam): every row read back across this port is
//     Zod-validated via `LocalSyncRowSchema` before crossing the boundary.
//   - Expected failures return `Result<T, HarnessError>`; we never throw for
//     storage/validation errors.
//   - Derived counters (approvalCount / pendingApprovalCount / subTaskCount) are
//     NOT part of any row here — they are server-recomputed projections and are
//     never synced (contract §5). They live (if at all) inside `payload`, from
//     which the server already excludes them.

import type { Result } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../runtime/errors.js";

/**
 * The mutable synced families this store mirrors. Messages are insert-only and
 * handled by `LocalMessageStore`, so they are not a family here.
 *
 * `memory` (P5) rides this same path but mirrors into THREE local tables
 * (`memory_items` + `memory_fts` + `memory_vec`) in one transaction so desktop
 * recall is local-first (memory-and-tasks.md "Canonical home & mirror
 * direction"; contract §5).
 */
export const SyncFamilySchema = z.enum([
  "task",
  "approval",
  "schedule",
  "memory",
  "graph",
]);

export type SyncFamily = z.infer<typeof SyncFamilySchema>;

/**
 * Extra memory-only fields carried alongside the common sync fields. The mirror
 * needs these to write the FTS5 (`content` + `variants`) and vector
 * (`embedding`, gated on `embeddingStatus === "ready"`) tables in lockstep with
 * `memory_items`. Present only on `family === "memory"` rows.
 */
export interface MemorySyncFields {
  readonly employeeId: string;
  readonly workspaceId: string | null;
  readonly channel: string | null;
  readonly type: string;
  readonly category: string | null;
  readonly content: string;
  readonly variants: readonly string[];
  readonly confidence: number;
  readonly pinnedByUser: boolean;
  readonly supersededAt: number | null;
  readonly lastConfirmedAt: number | null;
  readonly embeddingStatus: "pending" | "ready" | "failed" | null;
  readonly embeddingVersion: number | null;
  /** 1536-dim vector; null until the Convex embed pass fills it. */
  readonly embedding: readonly number[] | null;
}

/**
 * Extra GRAPH-only fields carried alongside the common sync fields (P7). The
 * graph mirrors four ORG-shared tables (entities / links / relations / lookup)
 * discriminated by `kind`. Present only on `family === "graph"` rows. The
 * server-DERIVED `weight` rides here for local ranking but is recomputed from
 * the mirrored evidence — it is NOT a last-write field on the delta DTO.
 */
export interface GraphSyncFields {
  readonly kind: "entity" | "link" | "relation" | "lookup";
  // entity
  readonly type?: string;
  readonly name?: string;
  readonly normalizedName?: string;
  readonly aliases?: readonly string[];
  readonly metadata?: Readonly<Record<string, string>> | null;
  // link / relation
  readonly memoryId?: string;
  readonly entityId?: string;
  readonly fromEntityId?: string;
  readonly toEntityId?: string;
  readonly relation?: string;
  readonly weight?: number;
  readonly sourceMessageIds?: readonly string[];
  readonly stale?: boolean;
  // lookup
  readonly entries?: ReadonlyArray<{ memoryId: string; weight: number }>;
}

/**
 * One mirrored mutable row. This is the harness-internal shape (camelCase
 * mirror of the SQLite columns). It is shape-compatible with the
 * `capability-protocol` delta DTOs but defined locally — `agent-harness` may
 * import `capability-protocol`, but keeping the *storage* schema here keeps the
 * seam validation owned by the store.
 *
 * `scopeKey` is the per-family pull scope: `conversationId` for tasks/approvals,
 * `employeeId` for schedules. The store routes rows to their cursor by it.
 *
 * `rev` is nullable: a row with `rev === null` is a LOCAL UNSYNCED EDIT created
 * on this desktop that the server has not yet accepted. The apply rule must NOT
 * overwrite such a row from a stale pull; it is pushed via the outbox and the
 * server assigns its `rev` on accept (contract §5).
 *
 * `deletedAt` is the tombstone: a non-null value means the row was deleted on
 * the server; applying it removes the local row.
 */
export const LocalSyncRowSchema = z.object({
  family: SyncFamilySchema,
  /** Primary key within the family (taskId / approvalId / scheduleId). */
  entityId: z.string().min(1),
  /** Per-family pull scope key (conversationId or employeeId). */
  scopeKey: z.string().min(1),
  orgId: z.string().min(1),
  /** Server-assigned monotonic revision; null = local unsynced edit. */
  rev: z.number().int().nonnegative().nullable(),
  /** Soft-delete tombstone (server ms); null = live row. */
  deletedAt: z.number().int().nonnegative().nullable(),
  /** Local-origin idempotency key for echo dedupe; null for cloud-origin rows. */
  requestId: z.string().min(1).nullable(),
  /**
   * Full renderable product slice as a JSON object. Excludes derived counters
   * (contract §5). The store persists this verbatim and the renderer reads it.
   */
  payload: z.record(z.string(), z.unknown()),
  /** Local write time (ISO). */
  updatedAt: z.string().min(1),
});

export type LocalSyncRow = z.infer<typeof LocalSyncRowSchema>;

/**
 * Input to `applyDelta` for one pulled row. Same shape as `LocalSyncRow` minus
 * the locally-derived `updatedAt` (the store stamps that). A pulled row from
 * Convex always has a `rev` set (only accepted rows are pulled); the
 * `rev`-nullable case is for *local* writes via `upsertLocal`.
 */
export interface ApplyDeltaRow {
  readonly family: SyncFamily;
  readonly entityId: string;
  readonly scopeKey: string;
  readonly orgId: string;
  readonly rev: number;
  readonly deletedAt: number | null;
  readonly requestId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  /**
   * Present only when `family === "memory"`. Carries the FTS5 + vector columns
   * so `applyMemoryRow` can write `memory_items`/`memory_fts`/`memory_vec` in
   * one transaction. The store throws if a `memory` row arrives without it.
   */
  readonly memory?: MemorySyncFields;
  /**
   * Present only when `family === "graph"`. Carries the kind-specific graph
   * columns so the graph mirror can write the right org-shared table. The store
   * throws if a `graph` row arrives without it.
   */
  readonly graph?: GraphSyncFields;
}

/**
 * Input to `upsertLocal` for a desktop-originated mutable row that has not yet
 * synced. `rev` is absent — the server assigns it on accept. `requestId` is the
 * idempotency key used to dedupe the echo when the row pulls back.
 */
export interface UpsertLocalRow {
  readonly family: SyncFamily;
  readonly entityId: string;
  readonly scopeKey: string;
  readonly orgId: string;
  readonly requestId: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /**
   * Present only when `family === "memory"` — a desktop-origin memory edit
   * created offline. The vector is typically null (desktop has no local
   * embedder; the Convex embed pass fills it on reconnect, then syncs it back
   * as `ready`), so the FTS5 row is written but `memory_vec` is skipped until
   * the embedding arrives (memory-and-tasks.md "Embedding lifecycle").
   */
  readonly memory?: MemorySyncFields;
}

/** Outcome of applying a single delta row (for test assertions + diagnostics). */
export type ApplyOutcome =
  | "inserted"
  | "updated"
  | "deleted"
  | "ignored_stale"
  | "ignored_unsynced_local"
  | "adopted_echo";

export interface ApplyDeltaResult {
  /** Per-row outcomes, in input order. */
  readonly outcomes: readonly ApplyOutcome[];
}

/**
 * Per-scope sync cursor. Mutable families advance `lastRev`; the insert-only
 * message family advances `lastSeq` (handled by `LocalMessageStore`, but the
 * cursor table is shared so it lives here). Exactly one of the two is set per
 * scope; the other is null.
 */
export const SyncCursorSchema = z.object({
  scopeKey: z.string().min(1),
  lastRev: z.number().int().nonnegative().nullable(),
  lastSeq: z.number().int().nonnegative().nullable(),
  updatedAt: z.string().min(1),
});

export type SyncCursorRecord = z.infer<typeof SyncCursorSchema>;

export interface SetCursorInput {
  readonly scopeKey: string;
  readonly lastRev?: number | null;
  readonly lastSeq?: number | null;
}

export interface LocalSyncStore {
  /**
   * Apply a batch of pulled delta rows (one family, already validated upstream).
   * The apply rule (contract §5):
   *   - overwrite the local row ONLY if the incoming `rev` is strictly greater
   *     than the local row's `rev`;
   *   - a local UNSYNCED edit (local `rev === null`) survives a stale pull — it
   *     is left in place to be pushed via the outbox;
   *   - a tombstone (`deletedAt` set) deletes the local row;
   *   - if the incoming row is the local row's own echo (same `requestId`, and
   *     the local row has no `rev` yet) adopt the server `rev` WITHOUT rewriting
   *     the payload.
   * Idempotent: re-applying the same batch is a no-op (lower/equal rev ignored).
   */
  applyDelta(
    family: SyncFamily,
    rows: readonly ApplyDeltaRow[],
  ): Promise<Result<ApplyDeltaResult, HarnessError>>;

  /**
   * Write a desktop-originated mutable row that has not synced yet (no `rev`).
   * Used by local agent runs that create/edit a task/approval/schedule offline.
   * The row is pushed via the outbox; the server assigns its `rev` on accept and
   * the echo is reconciled by `applyDelta`.
   */
  upsertLocal(row: UpsertLocalRow): Promise<Result<void, HarnessError>>;

  /** Single row by family + id, or null if absent. */
  getRow(
    family: SyncFamily,
    entityId: string,
  ): Promise<Result<LocalSyncRow | null, HarnessError>>;

  /** Live (non-tombstoned) rows for a family within a pull scope, for rendering. */
  listByScope(
    family: SyncFamily,
    scopeKey: string,
  ): Promise<Result<readonly LocalSyncRow[], HarnessError>>;

  /** Read a cursor, or null if none has been set for `scopeKey`. */
  getCursor(
    scopeKey: string,
  ): Promise<Result<SyncCursorRecord | null, HarnessError>>;

  /** Upsert a cursor (high-water mark) for `scopeKey`. */
  setCursor(input: SetCursorInput): Promise<Result<void, HarnessError>>;
}

/**
 * Build the per-family scope cursor key. Tasks/approvals are keyed by
 * conversation; schedules by employee; memory by `<orgId>:<employeeId>`
 * (the AI-employee retrieval axis — memory-and-tasks.md "Scope model"). Messages
 * (handled elsewhere) use `msg:<conversationId>`. Centralised so the desktop
 * pull driver and the store agree on the key format.
 *
 * For memory the caller passes the composite scope id `<orgId>:<employeeId>`,
 * yielding `memory:<orgId>:<employeeId>` (P5 doc Net-new #3).
 */
export function syncCursorScopeKey(
  family: SyncFamily | "message",
  scopeId: string,
): string {
  const prefix =
    family === "task"
      ? "task"
      : family === "approval"
        ? "approval"
        : family === "schedule"
          ? "schedule"
          : family === "memory"
            ? "memory"
            : family === "graph"
              ? "graph"
              : "msg";
  return `${prefix}:${scopeId}`;
}

/** Build the memory pull-scope id `<orgId>:<employeeId>` for `syncCursorScopeKey`. */
export function memorySyncScopeId(orgId: string, employeeId: string): string {
  return `${orgId}:${employeeId}`;
}
