// SQLite-backed `LocalEventLedger`. Phase 05 Chunk 3.
//
// DP-05-f (LOCKED): underlying SqliteStore already applies WAL/NORMAL/FK ON/
// busy_timeout=5000. We rely on those pragmas here.
// DP-05-l (LOCKED): we DO NOT widen HarnessErrorSchema. Constraint failures
// map to existing `validation_error` (with `path: ["seq"]` for the PRIMARY KEY
// `(agent_run_id, seq)`, and `path: ["eventId"]` for the unique `event_id`
// index). Everything else routes through `toStorageHarnessError`.
// R2 (sync IO inside async wrappers): better-sqlite3 is synchronous; the
// `async` on `append` / `head` is a thin wrapper that lets us satisfy the
// Promise-returning `LocalEventLedger` interface without scheduling extra
// microtasks. Callers MUST NOT hold the event loop across multi-thousand-row
// transactions — bound batch sizes upstream.
// R7 (single-writer invariant): only the agent-host process opens the DB.
// `seq` allocation lives in `events/event-seq.ts` (and is wrapped by
// `events/append-run-event.ts`). This ledger does NOT generate seqs; it
// ENFORCES uniqueness via the `PRIMARY KEY (agent_run_id, seq)` constraint
// and surfaces a typed validation error when a duplicate slips through.
// R9 (Zod-validated rows): every row crossing back into the harness goes
// through `AgentRunEventSchema.safeParse()`. We never `as AgentRunEvent`.
//
// Implementation note on transactions: better-sqlite3 `Statement.run()` is
// already atomic for a single-row INSERT, so we deliberately do NOT wrap the
// `append` insert in `store.transaction(...)` — that would add overhead for no
// crash-safety benefit. Multi-row appends (none in Phase 05 today) would need
// the wrap.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import type { AgentRunId } from "../../runtime/run-config.js";
import {
  type AgentRunEvent,
  AgentRunEventSchema,
} from "../../events/event-envelope.js";
import type {
  AppendedEvent,
  LedgerReadRange,
  LocalEventLedger,
} from "../../events/local-event-ledger.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore } from "./sqlite-store.js";

interface AgentRunEventRow {
  readonly agent_run_id: string;
  readonly seq: number;
  readonly event_id: string;
  readonly workflow_run_id: string | null;
  readonly type: string;
  readonly source: string;
  readonly created_at: string;
  readonly payload_json: string;
}

interface AgentRunEventReadBindings {
  readonly agentRunId: string;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly limit: number;
}

interface HeadRow {
  readonly s: number;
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

function validationErrorFromIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): HarnessError {
  const first = issues[0];
  return {
    kind: "validation_error",
    path: first
      ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
      : [],
    message: first ? first.message : "invalid agent run event",
  };
}

function mapInsertError(value: unknown): HarnessError {
  if (!isSqliteLikeError(value)) {
    return toStorageHarnessError(value, { op: "append" });
  }
  if (value.code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
    return {
      kind: "validation_error",
      path: ["seq"],
      message: "duplicate (agent_run_id, seq)",
    };
  }
  if (value.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return {
      kind: "validation_error",
      path: ["eventId"],
      message: "duplicate event_id",
    };
  }
  return toStorageHarnessError(value, { op: "append" });
}

function parseRow(row: AgentRunEventRow): Result<AgentRunEvent, HarnessError> {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt agent_run_events payload at ${row.agent_run_id}:${row.seq}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate = {
    eventId: row.event_id,
    agentRunId: row.agent_run_id,
    ...(row.workflow_run_id !== null
      ? { workflowRunId: row.workflow_run_id }
      : {}),
    seq: row.seq,
    createdAt: row.created_at,
    source: row.source,
    type: row.type,
    payload,
  };
  const parsed = AgentRunEventSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: `corrupt agent_run_events row at ${row.agent_run_id}:${row.seq}: ${
        first ? first.message : "invalid event"
      }`,
    });
  }
  return ok(parsed.data);
}

const INSERT_SQL =
  "INSERT INTO agent_run_events " +
  "(agent_run_id, seq, event_id, workflow_run_id, type, source, created_at, payload_json) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

const READ_SQL =
  "SELECT agent_run_id, seq, event_id, workflow_run_id, type, source, created_at, payload_json " +
  "FROM agent_run_events " +
  "WHERE agent_run_id = @agentRunId AND seq >= @fromSeq AND seq <= @toSeq " +
  "ORDER BY seq ASC " +
  "LIMIT @limit";

const HEAD_SQL =
  "SELECT COALESCE(MAX(seq), 0) AS s FROM agent_run_events WHERE agent_run_id = ?";

// SQLite INTEGER ceiling for the LIMIT bind on an open-ended read.
// 2^53 - 1 is JavaScript's `Number.MAX_SAFE_INTEGER`; better-sqlite3 binds it
// as a 64-bit signed integer without overflow.
const READ_LIMIT_UNBOUNDED = Number.MAX_SAFE_INTEGER;

export interface CreateSqliteEventLedgerOptions {
  readonly store: SqliteStore;
}

export function createSqliteEventLedger(
  options: CreateSqliteEventLedgerOptions,
): LocalEventLedger {
  const { store } = options;
  // Prepare once; better-sqlite3 caches the compiled statement.
  type InsertBind = [
    string,
    number,
    string,
    string | null,
    string,
    string,
    string,
    string,
  ];
  const insertStmt = store.prepare<InsertBind, unknown>(INSERT_SQL);
  const readStmt = store.prepare<AgentRunEventReadBindings, AgentRunEventRow>(
    READ_SQL,
  );
  const headStmt = store.prepare<[string], HeadRow>(HEAD_SQL);

  async function append(
    event: AgentRunEvent,
  ): Promise<Result<AppendedEvent, HarnessError>> {
    const parsed = AgentRunEventSchema.safeParse(event);
    if (!parsed.success) {
      return err(validationErrorFromIssues(parsed.error.issues));
    }
    const validated = parsed.data;
    try {
      insertStmt.run(
        validated.agentRunId,
        validated.seq,
        validated.eventId,
        validated.workflowRunId ?? null,
        validated.type,
        validated.source,
        validated.createdAt,
        JSON.stringify(validated.payload),
      );
    } catch (caught: unknown) {
      return err(mapInsertError(caught));
    }
    return ok({ event: validated });
  }

  function read(range: LedgerReadRange): AsyncIterable<AgentRunEvent> {
    const bindings: AgentRunEventReadBindings = {
      agentRunId: range.agentRunId,
      fromSeq: range.fromSeq ?? 0,
      toSeq: range.toSeq ?? READ_LIMIT_UNBOUNDED,
      limit: range.limit ?? READ_LIMIT_UNBOUNDED,
    };
    return {
      async *[Symbol.asyncIterator](): AsyncGenerator<AgentRunEvent> {
        // `Statement.iterate` returns a SQLite cursor that holds a read lock
        // until exhausted or `.return()` is called. We finalize in `finally`
        // to release the cursor on early break / exception.
        const iter = readStmt.iterate(bindings);
        try {
          for (const row of iter) {
            const parsed = parseRow(row);
            if (parsed.isErr()) {
              throw parsed.error;
            }
            yield parsed.value;
          }
        } finally {
          // `IterableIterator.return` is optional per the TS lib; better-sqlite3
          // implements it. Guard for shape changes.
          if (typeof iter.return === "function") {
            iter.return();
          }
        }
      },
    };
  }

  async function head(agentRunId: AgentRunId): Promise<{ seq: number }> {
    const row = headStmt.get(agentRunId);
    return { seq: row?.s ?? 0 };
  }

  return { append, read, head };
}
