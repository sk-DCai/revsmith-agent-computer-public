// SQLite-backed `ProjectionQueuePort`. Phase 05 Chunk 6.
//
// Per docs/contracts/projection-queue-contract.md: items are idempotent by
// (agentRunId, seq, kind); projection is retryable and ordered per run; a
// projection failure must NOT lose local event-ledger data. The
// `idempotency_key` UNIQUE index in `projection_queue` enforces dedup; the FIFO
// is `(agent_run_id, seq, enqueued_at)` via `idx_projection_queue_order`.
// R7 (single-writer invariant): exactly one writer per local DB; multi-window
// desktop setups still share one agent-host child. Reads/writes here are not
// process-coordinated beyond the underlying SQLite WAL writer-lock.
// R9 (Zod-validate at the seam): every row crossing back into the harness goes
// through `ProjectionQueueItemSchema.safeParse()`; we never `as`-cast.
// DP-05-l (LOCKED): no HarnessError schema delta. Storage failures route
// through `toStorageHarnessError`. Idempotency-key collisions return `ok` to
// match the in-memory reference byte-for-byte; item_id-only collisions are a
// distinct caller error and return `validation_error{ path: ["itemId"] }`.
//
// Crash-safety note: `flush()` reads a batch in one short transaction, COMMITs
// immediately, then calls the async `handler(batch)`. On `handler ok` we open
// a second transaction to DELETE the flushed item_ids. If the process dies
// AFTER the handler ack but BEFORE the DELETE, those items WILL re-flush on
// next start — that is intentional and consistent with the contract: projection
// is retryable and item handlers must be idempotent. (The working-doc spec
// said "long-lived BEGIN IMMEDIATE across the handler"; that wording assumed a
// synchronous handler. better-sqlite3 transactions are synchronous and we
// cannot hold one across `await`. Deviation documented here.)
//
// P5 (Projection-queue retention): corrupt-row dead-letter quarantine.
// Previously a corrupt / unparseable row failed the WHOLE flush batch and
// remained at the head of the FIFO, blocking ALL projection for that DB on
// every subsequent flush — forever, with no observability. A permanently
// unprojectable row can never drain, so blocking on it starves the entire
// outbox. `flush()` now MOVES the single corrupt row out of the hot path into
// `projection_queue_dead` (one transaction: INSERT into dead + DELETE from the
// live queue) and proceeds with the rest of the batch. The corrupt payload is
// preserved for diagnostics — we never lose local event-ledger data per
// `projection-queue-contract.md`. The dead-row count is the observability
// counter, surfaced through the retention audit (`audit_purge_log` class
// `projection_queue_dead`) and readable via `deadCount()`.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import {
  type ProjectionFlushHandler,
  type ProjectionFlushOptions,
  type ProjectionFlushResult,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
  type ProjectionQueuePort,
} from "../../projection/projection-queue.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite-store.js";

const DEFAULT_MAX_BATCH = 100;

interface ProjectionQueueRow {
  readonly item_id: string;
  readonly item_kind: string;
  readonly agent_run_id: string;
  readonly seq: number;
  readonly idempotency_key: string;
  readonly payload_json: string;
  readonly enqueued_at: string;
}

interface SqliteLikeError {
  readonly code: string;
  readonly message: string;
}

function isSqliteLikeError(value: unknown): value is SqliteLikeError {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { code?: unknown; message?: unknown };
  return (
    typeof v.code === "string" &&
    v.code.startsWith("SQLITE_") &&
    typeof v.message === "string"
  );
}

/**
 * Mirror of `projection-queue.ts::projectionIdempotencyKey` byte-for-byte.
 * If we ever drift from the in-memory impl, dedup semantics diverge.
 */
function projectionIdempotencyKey(item: ProjectionQueueItem): string {
  return (
    item.idempotencyKey ??
    `${item.agentRunId}:${item.seq}:${item.itemKind}`
  );
}

/**
 * Safely extract a human-readable reason from any `HarnessError` variant. Most
 * variants carry a `message`, but a couple (e.g. `cancelled`) carry `reason`
 * instead; this avoids a non-exhaustive narrow at the dead-letter call site.
 */
function harnessErrorMessage(error: HarnessError): string {
  if ("message" in error && typeof error.message === "string") {
    return error.message;
  }
  if ("reason" in error && typeof error.reason === "string") {
    return error.reason;
  }
  return error.kind;
}

function validationErrorFromIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): HarnessError {
  const first = issues[0];
  return {
    kind: "validation_error",
    path: first
      ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
      : [],
    message: first ? first.message : "invalid projection queue item",
  };
}

function parseRow(row: ProjectionQueueRow): Result<ProjectionQueueItem, HarnessError> {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt projection_queue payload at ${row.agent_run_id}:${row.seq}:${row.item_id}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate: ProjectionQueueItem = {
    itemId: row.item_id,
    itemKind: row.item_kind as ProjectionQueueItem["itemKind"],
    agentRunId: row.agent_run_id as ProjectionQueueItem["agentRunId"],
    seq: row.seq,
    idempotencyKey: row.idempotency_key,
    payload,
    enqueuedAt: row.enqueued_at,
  };
  const parsed = ProjectionQueueItemSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: `corrupt projection_queue row at ${row.agent_run_id}:${row.seq}:${row.item_id}: ${
        first ? first.message : "invalid projection item"
      }`,
    });
  }
  return ok(parsed.data);
}

const INSERT_SQL =
  "INSERT INTO projection_queue " +
  "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?)";

const SELECT_BATCH_SQL =
  "SELECT item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at " +
  "FROM projection_queue " +
  "ORDER BY agent_run_id ASC, seq ASC, enqueued_at ASC " +
  "LIMIT ?";

const DELETE_BY_ID_SQL = "DELETE FROM projection_queue WHERE item_id = ?";

// P5: dead-letter quarantine. Move a corrupt row out of the live FIFO so it can
// never block the batch again, preserving its raw payload for diagnostics.
const INSERT_DEAD_SQL =
  "INSERT OR IGNORE INTO projection_queue_dead " +
  "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at, dead_reason, dead_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

const COUNT_DEAD_SQL = "SELECT COUNT(*) AS c FROM projection_queue_dead";

export interface CreateSqliteProjectionQueueOptions {
  readonly store: SqliteStore;
}

export function createSqliteProjectionQueue(
  options: CreateSqliteProjectionQueueOptions,
): ProjectionQueuePort {
  const { store } = options;

  type InsertBind = [
    string, // item_id
    string, // item_kind
    string, // agent_run_id
    number, // seq
    string, // idempotency_key
    string, // payload_json
    string, // enqueued_at
  ];

  const insertStmt = store.prepare<InsertBind, unknown>(INSERT_SQL);
  const selectBatchStmt = store.prepare<[number], ProjectionQueueRow>(
    SELECT_BATCH_SQL,
  );
  // Code H-2 / DB C1 (Phase 05 review): hoist the per-batch DELETE so
  // `flush()` does not re-prepare on every call. Consistent with `insertStmt`
  // and `selectBatchStmt` above.
  const deleteByIdStmt = store.prepare<[string], unknown>(DELETE_BY_ID_SQL);
  // P5: dead-letter quarantine statements, hoisted for the same reason.
  type DeadBind = [
    string, // item_id
    string, // item_kind
    string, // agent_run_id
    number, // seq
    string, // idempotency_key
    string, // payload_json
    string, // enqueued_at
    string, // dead_reason
    string, // dead_at
  ];
  const insertDeadStmt = store.prepare<DeadBind, unknown>(INSERT_DEAD_SQL);
  const countDeadStmt = store.prepare<[], { readonly c: number }>(
    COUNT_DEAD_SQL,
  );

  // Move ONE corrupt row out of the live FIFO into the dead-letter table in a
  // single transaction (INSERT into dead + DELETE from live). The raw row is
  // preserved verbatim; `reason` is the parse-failure message. Idempotent on
  // re-run via `INSERT OR IGNORE` on the dead-table PK (item_id).
  function quarantineCorruptRow(row: ProjectionQueueRow, reason: string): void {
    store.transaction((_tx: SqliteTx) => {
      insertDeadStmt.run(
        row.item_id,
        row.item_kind,
        row.agent_run_id,
        row.seq,
        row.idempotency_key,
        row.payload_json,
        row.enqueued_at,
        reason,
        new Date().toISOString(),
      );
      deleteByIdStmt.run(row.item_id);
    });
  }

  async function enqueue(
    item: ProjectionQueueItem,
  ): Promise<Result<void, HarnessError>> {
    const parsed = ProjectionQueueItemSchema.safeParse(item);
    if (!parsed.success) {
      return err(validationErrorFromIssues(parsed.error.issues));
    }
    const validated = parsed.data;
    const key = projectionIdempotencyKey(validated);
    let payloadJson: string;
    try {
      payloadJson = JSON.stringify(validated.payload);
    } catch (caught) {
      // JSON.stringify throws on circular structures - programmer error.
      return err({
        kind: "programmer_error",
        message: `projection payload not JSON-serializable: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
      });
    }
    try {
      insertStmt.run(
        validated.itemId,
        validated.itemKind,
        validated.agentRunId,
        validated.seq,
        key,
        payloadJson,
        validated.enqueuedAt,
      );
    } catch (caught: unknown) {
      if (isSqliteLikeError(caught)) {
        // Distinguish item_id PK collision (caller bug) from idempotency_key
        // UNIQUE collision (idempotent enqueue per contract).
        if (caught.code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
          return err({
            kind: "validation_error",
            path: ["itemId"],
            message: "duplicate item_id",
          });
        }
        if (caught.code === "SQLITE_CONSTRAINT_UNIQUE") {
          // Idempotency-key collision: matches in-memory `ok(undefined)` for
          // dedup, satisfying contract "items are idempotent by (agentRunId,
          // seq, kind)".
          return ok(undefined);
        }
      }
      return err(
        toStorageHarnessError(caught, { op: "projection_queue.enqueue" }),
      );
    }
    return ok(undefined);
  }

  async function flush(
    handler: ProjectionFlushHandler,
    opts?: ProjectionFlushOptions,
  ): Promise<Result<ProjectionFlushResult, HarnessError>> {
    const maxBatch = opts?.maxBatch ?? DEFAULT_MAX_BATCH;
    if (maxBatch <= 0) {
      return err({
        kind: "validation_error",
        path: ["maxBatch"],
        message: "maxBatch must be positive",
      });
    }

    // Read the batch under a short transaction so the SELECT sees a consistent
    // snapshot. COMMIT immediately - we cannot hold a synchronous tx across an
    // async handler call (better-sqlite3 transactions are synchronous).
    let rows: ProjectionQueueRow[];
    try {
      rows = store.transaction((_tx: SqliteTx): ProjectionQueueRow[] =>
        selectBatchStmt.all(maxBatch),
      );
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "projection_queue.flush.select" }),
      );
    }

    if (rows.length === 0) {
      return ok({ flushed: 0, failed: 0 });
    }

    // R9: parse every row before crossing back into the harness. P5: a corrupt
    // row is permanently unprojectable — it can never parse back into a valid
    // `ProjectionQueueItem`, so leaving it at the head of the FIFO blocks every
    // later (good) row forever. We MOVE each corrupt row out of the live queue
    // into the `projection_queue_dead` quarantine table (preserving its raw
    // payload for diagnostics) and proceed with the parsable rows. The dead-row
    // count is the observability counter (`deadCount()` + retention audit).
    const batch: ProjectionQueueItem[] = [];
    const itemIdsToDelete: string[] = [];
    for (const row of rows) {
      const parsed = parseRow(row);
      if (parsed.isErr()) {
        try {
          quarantineCorruptRow(row, harnessErrorMessage(parsed.error));
        } catch (caught) {
          return err(
            toStorageHarnessError(caught, {
              op: "projection_queue.flush.quarantine",
            }),
          );
        }
        continue;
      }
      batch.push(parsed.value);
      itemIdsToDelete.push(row.item_id);
    }

    if (batch.length === 0) {
      // Every selected row was corrupt and has been quarantined; nothing to
      // hand the handler. A subsequent flush sees the next FIFO slice.
      return ok({ flushed: 0, failed: 0 });
    }

    const handlerResult = await handler(batch);
    if (handlerResult.isErr()) {
      // Items remain in the queue on handler failure - matches in-memory
      // semantics. The caller surfaces the count via `failed`.
      return ok({ flushed: 0, failed: batch.length });
    }

    // Delete the flushed item_ids in a single transaction. A crash between the
    // handler ack and this DELETE will re-flush the items on next start; that
    // is intentional and the contract requires handler idempotency.
    try {
      store.transaction((_tx: SqliteTx) => {
        for (const itemId of itemIdsToDelete) {
          deleteByIdStmt.run(itemId);
        }
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "projection_queue.flush.delete" }),
      );
    }

    return ok({ flushed: batch.length, failed: 0 });
  }

  async function deadCount(): Promise<Result<number, HarnessError>> {
    try {
      const row = countDeadStmt.get();
      return ok(row?.c ?? 0);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "projection_queue.deadCount" }),
      );
    }
  }

  return { enqueue, flush, deadCount };
}
