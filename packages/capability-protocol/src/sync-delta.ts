// Delta-sync DTO schemas (P3 — mutable-entity delta sync).
//
// These are the cross-runtime boundary shapes for the bidirectional delta sync
// described in `docs/contracts/message-persistence-and-sync-contract.md` §5/§8.
// Convex emits delta rows for the user's own conversations; the desktop pull
// driver validates them here before applying into local SQLite (contract §6 —
// Zod at every boundary).
//
// Boundary note: `packages/capability-protocol` has `allowed: []` in
// `.dependency-cruiser.cjs`, so these shapes are defined locally and import
// neither Convex (`Doc`/`Id`) nor harness (`LocalSyncRow`) types. Convex
// re-validates against its own schema at the server boundary; the harness
// re-validates against its store schema at the SQLite seam. Keep the three in
// sync by shape.
//
// LOCKED design rules encoded here (contract §5, §9; P3 doc Net-new #6):
//   - Every mutable delta row carries a server-assigned monotonic `rev` and a
//     soft-delete `deletedAt` tombstone. Last-write is resolved by `rev`
//     (which the Convex server derives from server time) — NEVER by a
//     client-supplied wall clock. There is intentionally NO client timestamp
//     field on any delta DTO; the only time-like field, `updatedAt`, is the
//     server-stamped value Convex wrote.
//   - Derived counters (`approvalCount`, `pendingApprovalCount`,
//     `subTaskCount`) are server-recomputed projections and are EXCLUDED from
//     every delta DTO (contract §5 "derived counters are NEVER synced"). The
//     task delta schema below is `.strict()` so a counter field would fail
//     validation, and `DERIVED_COUNTER_FIELDS` documents the exclusion for the
//     type-level + runtime guards.

import { z } from "zod";

/**
 * The mutable synced families (contract §5). Messages are insert-only and use
 * a separate insert DTO, so they are not part of this union.
 *
 * `memory` (P5) rides this same mutable path — `memoryItems` carry a
 * server-assigned `rev` + soft-delete tombstone and mirror down into the
 * desktop SQLite memory mirror (`sqlite-vec` + FTS5) for offline recall
 * (memory-and-tasks.md "Canonical home & mirror direction"; contract §5
 * "Memory is also mirrored"). Memory gets its OWN family — it is NOT overloaded
 * onto `task_or_project` (memory-and-tasks.md "Projection families").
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
 * Derived counter/weight field names that MUST NOT appear in any delta DTO. The
 * server recomputes these from source/evidence rows in the same mutation
 * (contract §5; memory-and-tasks.md "Derived-counter principle"); the client
 * holds optimistic local values and the server recompute wins on sync. Exported
 * so both Convex and the harness can assert exclusion at runtime.
 *
 * P7 adds graph edge `weight` — it is server-DERIVED from evidence rows
 * (sourceMessageIds count / confidence), never a client last-write, so it is
 * excluded from the graph delta DTO exactly like the task counters.
 */
export const DERIVED_COUNTER_FIELDS = [
  "approvalCount",
  "pendingApprovalCount",
  "subTaskCount",
  "weight",
] as const;

export type DerivedCounterField = (typeof DERIVED_COUNTER_FIELDS)[number];

// Server-assigned monotonic revision. Non-negative integer. Required on every
// delta row Convex emits (a row without a `rev` has never been accepted by the
// server, so it is never part of a *pull*).
const revSchema = z.number().int().nonnegative();

// Soft-delete tombstone — the Convex server time (ms) at which the row was
// deleted, or null for a live row. Server-stamped; clients never set it.
const deletedAtSchema = z.number().int().nonnegative().nullable();

// Server-stamped last-write time (ms). This is Convex `Date.now()` recorded by
// the mutation, NOT a client clock. Present so the UI can show "updated X ago";
// conflict resolution uses `rev`, not this field.
const serverUpdatedAtSchema = z.number().int().nonnegative();

/**
 * Task delta row. `.strict()` rejects any extra key — this is the type-level +
 * runtime guard that derived counters can never ride a task delta. `payload` is
 * the renderable product slice; it is intentionally an opaque record so the
 * desktop can store + render it without this package importing the Convex task
 * shape. The scope key (`conversationId`) lets the client route the row to the
 * right pull cursor.
 */
export const TaskDeltaSchema = z
  .object({
    family: z.literal("task"),
    taskId: z.string().min(1),
    conversationId: z.string().min(1),
    orgId: z.string().min(1),
    status: z.string().min(1),
    title: z.string().nullable(),
    description: z.string().nullable(),
    rev: revSchema,
    deletedAt: deletedAtSchema,
    updatedAt: serverUpdatedAtSchema,
    // Idempotency key for local-origin rows echoing back through sync (contract
    // §5 dedupe / P3 doc Risk 3). Null for cloud-origin rows.
    requestId: z.string().min(1).nullable(),
    // Opaque renderable product slice. The desktop persists this JSON and
    // renders from it; counters are NOT included by the server when it builds
    // this payload.
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export type TaskDelta = z.infer<typeof TaskDeltaSchema>;

/**
 * Approval delta row. Approvals belong to a task, which belongs to a
 * conversation; `conversationId` is the resolved pull scope. `status` is kept a
 * free-form string (schema comment L572) — allowed values are validated in the
 * mutation, not here.
 */
export const ApprovalDeltaSchema = z
  .object({
    family: z.literal("approval"),
    approvalId: z.string().min(1),
    taskId: z.string().min(1).nullable(),
    conversationId: z.string().min(1),
    orgId: z.string().min(1),
    status: z.string().min(1),
    rev: revSchema,
    deletedAt: deletedAtSchema,
    updatedAt: serverUpdatedAtSchema,
    requestId: z.string().min(1).nullable(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export type ApprovalDelta = z.infer<typeof ApprovalDeltaSchema>;

/**
 * Schedule delta row. Schedules are employee-scoped (no conversation); the pull
 * scope is `employeeId`.
 */
export const ScheduleDeltaSchema = z
  .object({
    family: z.literal("schedule"),
    scheduleId: z.string().min(1),
    employeeId: z.string().min(1),
    orgId: z.string().min(1),
    isActive: z.boolean(),
    rev: revSchema,
    deletedAt: deletedAtSchema,
    updatedAt: serverUpdatedAtSchema,
    requestId: z.string().min(1).nullable(),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export type ScheduleDelta = z.infer<typeof ScheduleDeltaSchema>;

// Embedding-status enum mirrored from the Convex `memoryItems` schema + the
// LOCKED embedding lifecycle (memory-and-tasks.md "Embedding lifecycle"). The
// mirror only writes a `memory_vec` row when status === "ready" (a `pending`
// row is findable via FTS5 but skipped by vector search until embedded).
const memoryEmbeddingStatusSchema = z
  .enum(["pending", "ready", "failed"])
  .nullable();

// The LOCKED gemini-embedding-2 Matryoshka-truncated dimension (1536). A vector
// of the wrong length is rejected at the seam so a stale-version row can never
// be inserted into the fixed-width `memory_vec` table. `null` for a row that
// has not been embedded yet (status pending/failed).
const MEMORY_EMBEDDING_DIM = 1536;
const memoryEmbeddingSchema = z
  .array(z.number())
  .length(MEMORY_EMBEDDING_DIM)
  .nullable();

/**
 * Memory delta row (P5). `memoryItems` are mutable synced entities: they carry
 * a server-assigned `rev` + soft-delete tombstone (`deletedAt`) like the other
 * mutable families, and ALSO the embedding lifecycle + facet columns the
 * desktop mirror needs to write all three local tables (`memory_items` +
 * `memory_fts` + `memory_vec`) in one transaction.
 *
 * Server-time only (contract §5): there is no client clock field; `updatedAt`
 * is the Convex-stamped value, conflict resolution uses `rev`. `.strict()`
 * rejects extra keys.
 *
 * The scope key is `(orgId, employeeId)` — the AI-employee retrieval axis
 * (memory-and-tasks.md "Scope model"). The desktop routes the row to the
 * `memory:<orgId>:<employeeId>` pull cursor.
 *
 * `embedding` is the 1536-dim vector carried as a normal column (memory-and-tasks.md
 * "One model, one dimension everywhere → vectors sync as a normal column"). It
 * is `null` until the Convex embed pass fills it; the mirror inserts into
 * `memory_vec` ONLY when `embeddingStatus === "ready"` AND `embedding` is
 * present.
 */
export const MemoryDeltaSchema = z
  .object({
    family: z.literal("memory"),
    memoryId: z.string().min(1),
    orgId: z.string().min(1),
    employeeId: z.string().min(1),
    // Facet/render columns (mirror to `memory_items`).
    workspaceId: z.string().min(1).nullable(),
    channel: z.string().min(1).nullable(),
    type: z.string().min(1),
    category: z.string().min(1).nullable(),
    content: z.string(),
    variants: z.array(z.string()),
    confidence: z.number(),
    pinnedByUser: z.boolean(),
    supersededAt: z.number().int().nonnegative().nullable(),
    lastConfirmedAt: z.number().int().nonnegative().nullable(),
    // Embedding lifecycle (LOCKED).
    embeddingStatus: memoryEmbeddingStatusSchema,
    embeddingVersion: z.number().int().nonnegative().nullable(),
    embedding: memoryEmbeddingSchema,
    // Mutable-sync fields (same as the other families).
    rev: revSchema,
    deletedAt: deletedAtSchema,
    updatedAt: serverUpdatedAtSchema,
    // Idempotency key for desktop-origin rows echoing back through Convex.
    requestId: z.string().min(1).nullable(),
    // Opaque renderable product slice for the memory tab.
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export type MemoryDelta = z.infer<typeof MemoryDeltaSchema>;

/**
 * Graph delta row (P7). The entity graph (`memoryEntities` / `memoryEntityLinks`
 * / `memoryEntityRelations` / `memoryGraphLookup`) mirrors down so OFFLINE recall
 * has the graph floor (memory-and-tasks.md "Graph as the third RRF stream").
 *
 * Scope is the ORG — entities/graph are org-SHARED across AI employees (Scope
 * model LOCKED), unlike memory's `(orgId, employeeId)` axis. The desktop routes
 * the row to the `graph:<orgId>` pull cursor.
 *
 * The four graph row kinds ride one family discriminated by `kind`. The
 * server-DERIVED `weight` is intentionally ABSENT (it is in DERIVED_COUNTER_FIELDS
 * and recomputed locally from the mirrored evidence); `.strict()` rejects it.
 * `payload` carries the renderable/queryable slice (names, aliases, relation,
 * entries) with weight stripped.
 */
export const GraphDeltaSchema = z
  .object({
    family: z.literal("graph"),
    // entity | link | relation | lookup — the graph table this row mirrors.
    kind: z.enum(["entity", "link", "relation", "lookup"]),
    entityRowId: z.string().min(1),
    orgId: z.string().min(1),
    rev: revSchema,
    deletedAt: deletedAtSchema,
    updatedAt: serverUpdatedAtSchema,
    requestId: z.string().min(1).nullable(),
    // `weight` is NEVER carried here (derived). The payload is weight-stripped.
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export type GraphDelta = z.infer<typeof GraphDeltaSchema>;

/**
 * Discriminated union of all mutable delta rows. The desktop pull driver
 * validates a pulled row against this before `applyDelta`.
 */
export const MutableDeltaSchema = z.discriminatedUnion("family", [
  TaskDeltaSchema,
  ApprovalDeltaSchema,
  ScheduleDeltaSchema,
  MemoryDeltaSchema,
  GraphDeltaSchema,
]);

export type MutableDelta = z.infer<typeof MutableDeltaSchema>;

/**
 * Insert-only message row pulled from Convex (the easy half — contract §5
 * "messages are immutable → insert-only"). No `rev`/tombstone; the client
 * inserts ids it does not already have. `seq` is the per-conversation insert
 * cursor the pull advances. `uiParts` is the opaque sanitized AI SDK parts
 * array (mirrors `localMessageRowSchema`).
 */
export const MessageInsertSchema = z
  .object({
    messageId: z.string().min(1),
    conversationId: z.string().min(1),
    orgId: z.string().min(1),
    employeeId: z.string().min(1).nullable(),
    taskId: z.string().min(1).nullable(),
    agentRunId: z.string().min(1).nullable(),
    role: z.enum(["system", "user", "assistant"]),
    kind: z.string().min(1),
    channel: z.string().min(1),
    content: z.string(),
    uiParts: z.array(z.unknown()),
    requestId: z.string().min(1).nullable(),
    externalMessageId: z.string().min(1).nullable(),
    commitSeq: z.number().int().nullable(),
    // Per-conversation insert ordinal used as the message pull cursor. Convex
    // derives it from `_creationTime` ordering at query time.
    seq: z.number().int().nonnegative(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export type MessageInsert = z.infer<typeof MessageInsertSchema>;

/**
 * Per-scope sync cursor. `lastRev` is the high-water mark for mutable families
 * (tasks/approvals/schedules); `lastSeq` is the high-water mark for the
 * insert-only message family. Exactly one is meaningful per `scopeKey` (the
 * other stays null), but both columns exist on the row so one cursor table
 * serves every family.
 */
export const SyncCursorSchema = z
  .object({
    scopeKey: z.string().min(1),
    lastRev: z.number().int().nonnegative().nullable(),
    lastSeq: z.number().int().nonnegative().nullable(),
    updatedAt: z.string().min(1),
  })
  .strict();

export type SyncCursor = z.infer<typeof SyncCursorSchema>;

/**
 * A delta page returned by a Convex `listDeltaSince` query for one mutable
 * family + scope. `rows` are ordered ascending by `rev`; `nextRev` is the
 * highest `rev` in the page (the cursor to persist), or null when the page is
 * empty. Tombstones are included as rows with `deletedAt` set.
 */
export const MutableDeltaPageSchema = z
  .object({
    family: SyncFamilySchema,
    scopeKey: z.string().min(1),
    rows: z.array(MutableDeltaSchema),
    nextRev: revSchema.nullable(),
  })
  .strict();

export type MutableDeltaPage = z.infer<typeof MutableDeltaPageSchema>;

/**
 * A message insert page returned by `messages.listInsertsSince`. `rows` are
 * ordered ascending by `seq`; `nextSeq` is the highest `seq` in the page.
 */
export const MessageInsertPageSchema = z
  .object({
    scopeKey: z.string().min(1),
    rows: z.array(MessageInsertSchema),
    nextSeq: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type MessageInsertPage = z.infer<typeof MessageInsertPageSchema>;

/**
 * Compile-time assertion that no delta DTO contains a derived-counter key. If a
 * counter field is ever added to one of the delta payload schemas above, the
 * mapped type below resolves to `never` for that key and this assignment fails
 * to type-check. This is the type-level half of the "counters never synced"
 * guard (the runtime half is `assertNoDerivedCounters`).
 */
type ForbidDerivedCounters<T> = {
  [K in keyof T as K extends DerivedCounterField ? never : K]: T[K];
};

// If any of these gain a counter key, `Exact<...>` mismatch surfaces at build.
type _TaskDeltaHasNoCounters = ForbidDerivedCounters<TaskDelta> extends TaskDelta
  ? TaskDelta extends ForbidDerivedCounters<TaskDelta>
    ? true
    : never
  : never;
type _ApprovalDeltaHasNoCounters = ForbidDerivedCounters<ApprovalDelta> extends ApprovalDelta
  ? ApprovalDelta extends ForbidDerivedCounters<ApprovalDelta>
    ? true
    : never
  : never;
type _ScheduleDeltaHasNoCounters = ForbidDerivedCounters<ScheduleDelta> extends ScheduleDelta
  ? ScheduleDelta extends ForbidDerivedCounters<ScheduleDelta>
    ? true
    : never
  : never;
// P7 — the graph delta must never carry the derived `weight` (it is in
// DERIVED_COUNTER_FIELDS). The mapped type strips weight; the round-trip must be
// identity, proving no top-level weight field rides the DTO.
type _GraphDeltaHasNoCounters = ForbidDerivedCounters<GraphDelta> extends GraphDelta
  ? GraphDelta extends ForbidDerivedCounters<GraphDelta>
    ? true
    : never
  : never;

// Force the compiler to evaluate the guards (unused-value rule is satisfied via
// the `satisfies` check below).
const _taskGuard: _TaskDeltaHasNoCounters = true;
const _approvalGuard: _ApprovalDeltaHasNoCounters = true;
const _scheduleGuard: _ScheduleDeltaHasNoCounters = true;
const _graphGuard: _GraphDeltaHasNoCounters = true;
void _taskGuard;
void _approvalGuard;
void _scheduleGuard;
void _graphGuard;

/**
 * Runtime guard: asserts a delta payload record carries no derived-counter key.
 * The server uses this when building a delta payload (defense in depth — the
 * `.strict()` schema already rejects extras, but a payload `record` is open, so
 * this checks the nested `payload` too).
 */
export function assertNoDerivedCounters(
  payload: Readonly<Record<string, unknown>>,
): void {
  for (const field of DERIVED_COUNTER_FIELDS) {
    if (field in payload) {
      throw new Error(
        `delta payload must not include derived counter "${field}" (contract §5)`,
      );
    }
  }
}

/** Strip derived-counter keys from an opaque payload record (immutable copy). */
export function stripDerivedCounters(
  payload: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const forbidden = new Set<string>(DERIVED_COUNTER_FIELDS);
  for (const [key, value] of Object.entries(payload)) {
    if (forbidden.has(key)) continue;
    out[key] = value;
  }
  return out;
}

// Parse helpers (mirrors the `parse*` convention in `agent-host-ipc.ts`).

export function parseMutableDelta(value: unknown): MutableDelta {
  return MutableDeltaSchema.parse(value);
}

export function parseMemoryDelta(value: unknown): MemoryDelta {
  return MemoryDeltaSchema.parse(value);
}

export function parseGraphDelta(value: unknown): GraphDelta {
  return GraphDeltaSchema.parse(value);
}

/** The LOCKED memory embedding dimension (gemini-embedding-2, Matryoshka 1536). */
export { MEMORY_EMBEDDING_DIM };

export function parseMutableDeltaPage(value: unknown): MutableDeltaPage {
  return MutableDeltaPageSchema.parse(value);
}

export function parseMessageInsert(value: unknown): MessageInsert {
  return MessageInsertSchema.parse(value);
}

export function parseMessageInsertPage(value: unknown): MessageInsertPage {
  return MessageInsertPageSchema.parse(value);
}

export function parseSyncCursor(value: unknown): SyncCursor {
  return SyncCursorSchema.parse(value);
}
