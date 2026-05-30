// SQLite-backed `LocalSyncStore` (P3 — mutable-entity delta sync).
//
// Mirrors the user's own conversations' tasks/approvals/schedules into local
// SQLite so the desktop renders every tab locally (contract §3), and applies
// Convex deltas with last-write-by-rev + tombstone semantics (contract §5).
// Mirrors the existing adapter pattern (sqlite-message-store.ts):
//   - async wrapper over synchronous better-sqlite3 (R2);
//   - Zod validation at the seam on every row read back (R9 —
//     `LocalSyncRowSchema.safeParse`, never `as LocalSyncRow`);
//   - expected failures return `Result<T, HarnessError>` (storage errors route
//     through `toStorageHarnessError`).
//
// ── The apply rule (the core new logic, contract §5) ────────────────────────
// For each pulled mutable row (which always carries a server `rev`):
//   1. No local row        → INSERT (or, if a tombstone, no-op).
//   2. Local row, no `rev`  (local UNSYNCED edit):
//        a. same `request_id` as incoming → ECHO: adopt the server `rev`
//           WITHOUT rewriting the payload (the local edit IS the source).
//        b. different/absent request_id → keep the local edit (it is pushed via
//           the outbox; the server will assign its rev). Stale pull ignored.
//   3. Local row WITH `rev`:
//        a. incoming.rev >  local.rev → overwrite (tombstone ⇒ delete).
//        b. incoming.rev <= local.rev → ignore (idempotent re-apply / stale).
// A tombstone (`deletedAt` set) whose rev wins deletes the local row.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../../runtime/errors.js";
import { toStorageHarnessError } from "../../sqlite/errors.js";
import type { SqliteStore, Statement } from "../../sqlite/sqlite-store.js";

// Bind type for the variadic full-row upsert. The column count differs per
// family (different `extraColumns`), so the upsert statement is bound with a
// heterogeneous positional array; better-sqlite3 takes `...params`, so we type
// it as a rest-friendly tuple alias.
type UpsertBind = (string | number | null)[];
import {
  type ApplyDeltaResult,
  type ApplyDeltaRow,
  type ApplyOutcome,
  type LocalSyncRow,
  LocalSyncRowSchema,
  type LocalSyncStore,
  type SetCursorInput,
  type SyncCursorRecord,
  SyncCursorSchema,
  type SyncFamily,
  type UpsertLocalRow,
} from "../local-sync-store.js";

// Per-family table + column metadata. The three mirror tables share a shape but
// differ in the PK column name and the scope column name (conversation vs
// employee). Centralising this keeps the SQL string-building table-driven.
interface FamilyTable {
  readonly table: string;
  readonly idColumn: string;
  readonly scopeColumn: string;
  /** Extra non-payload scalar columns this family stores (rendered defaults). */
  readonly extraColumns: readonly string[];
}

const FAMILY_TABLES: Readonly<Record<SyncFamily, FamilyTable>> = {
  task: {
    table: "sync_tasks",
    idColumn: "task_id",
    scopeColumn: "conversation_id",
    extraColumns: ["status", "title", "description"],
  },
  approval: {
    table: "sync_approvals",
    idColumn: "approval_id",
    scopeColumn: "conversation_id",
    extraColumns: ["status", "task_id"],
  },
  schedule: {
    table: "sync_schedules",
    idColumn: "schedule_id",
    scopeColumn: "employee_id",
    extraColumns: ["is_active"],
  },
};

// Raw row shape read back from any mirror table. Extra scalar columns are read
// but the canonical render source is `payload_json`, so we only surface the
// common sync fields on `LocalSyncRow`.
interface SyncDbRow {
  readonly entity_id: string;
  readonly scope_key: string;
  readonly org_id: string;
  readonly rev: number | null;
  readonly deleted_at: number | null;
  readonly payload_json: string;
  readonly request_id: string | null;
  readonly updated_at: string;
}

interface CursorDbRow {
  readonly scope_key: string;
  readonly last_rev: number | null;
  readonly last_seq: number | null;
  readonly updated_at: string;
}

// Build the SELECT that normalises any family's PK + scope column to the common
// aliases `entity_id` / `scope_key`.
function selectByIdSql(meta: FamilyTable): string {
  return (
    `SELECT ${meta.idColumn} AS entity_id, ${meta.scopeColumn} AS scope_key, ` +
    `org_id, rev, deleted_at, payload_json, request_id, updated_at ` +
    `FROM ${meta.table} WHERE ${meta.idColumn} = ?`
  );
}

function selectLiveByScopeSql(meta: FamilyTable): string {
  return (
    `SELECT ${meta.idColumn} AS entity_id, ${meta.scopeColumn} AS scope_key, ` +
    `org_id, rev, deleted_at, payload_json, request_id, updated_at ` +
    `FROM ${meta.table} WHERE ${meta.scopeColumn} = ? AND deleted_at IS NULL ` +
    `ORDER BY updated_at ASC, ${meta.idColumn} ASC`
  );
}

// Extract a typed scalar from the payload for the denormalised render columns.
function payloadString(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): string | null {
  const v = payload[key];
  return typeof v === "string" ? v : null;
}

function payloadBoolInt(
  payload: Readonly<Record<string, unknown>>,
  key: string,
): number {
  return payload[key] === true ? 1 : 0;
}

// Build the column list + bind values for an INSERT/REPLACE of a row's
// denormalised scalar columns (per family). Returns ordered column names and
// matching values. `status` falls back to "" when absent so NOT NULL holds.
function extraColumnValues(
  family: SyncFamily,
  payload: Readonly<Record<string, unknown>>,
): { columns: readonly string[]; values: readonly (string | number | null)[] } {
  if (family === "task") {
    return {
      columns: ["status", "title", "description"],
      values: [
        payloadString(payload, "status") ?? "",
        payloadString(payload, "title"),
        payloadString(payload, "description"),
      ],
    };
  }
  if (family === "approval") {
    return {
      columns: ["status", "task_id"],
      values: [
        payloadString(payload, "status") ?? "",
        payloadString(payload, "taskId"),
      ],
    };
  }
  // schedule
  return {
    columns: ["is_active"],
    values: [payloadBoolInt(payload, "isActive")],
  };
}

function parseRow(
  family: SyncFamily,
  row: SyncDbRow,
): Result<LocalSyncRow, HarnessError> {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt ${family} sync payload_json at ${row.entity_id}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate = {
    family,
    entityId: row.entity_id,
    scopeKey: row.scope_key,
    orgId: row.org_id,
    rev: row.rev,
    deletedAt: row.deleted_at,
    requestId: row.request_id,
    payload,
    updatedAt: row.updated_at,
  };
  const parsed = LocalSyncRowSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: `corrupt ${family} sync row at ${row.entity_id}: ${
        first ? first.message : "invalid row"
      }`,
    });
  }
  return ok(parsed.data);
}

export interface CreateSqliteSyncStoreOptions {
  readonly store: SqliteStore;
  /** Override the wall clock (tests inject a deterministic ISO timestamp). */
  readonly now?: () => string;
}

export function createSqliteSyncStore(
  options: CreateSqliteSyncStoreOptions,
): LocalSyncStore {
  const { store } = options;
  const now = options.now ?? ((): string => new Date().toISOString());

  // Prepared SELECTs per family (read the current local row by id).
  const selectByIdStmts: Record<SyncFamily, Statement<[string], SyncDbRow>> = {
    task: store.prepare<[string], SyncDbRow>(selectByIdSql(FAMILY_TABLES.task)),
    approval: store.prepare<[string], SyncDbRow>(
      selectByIdSql(FAMILY_TABLES.approval),
    ),
    schedule: store.prepare<[string], SyncDbRow>(
      selectByIdSql(FAMILY_TABLES.schedule),
    ),
  };
  const selectLiveByScopeStmts: Record<
    SyncFamily,
    Statement<[string], SyncDbRow>
  > = {
    task: store.prepare<[string], SyncDbRow>(
      selectLiveByScopeSql(FAMILY_TABLES.task),
    ),
    approval: store.prepare<[string], SyncDbRow>(
      selectLiveByScopeSql(FAMILY_TABLES.approval),
    ),
    schedule: store.prepare<[string], SyncDbRow>(
      selectLiveByScopeSql(FAMILY_TABLES.schedule),
    ),
  };

  const selectCursorStmt = store.prepare<[string], CursorDbRow>(
    "SELECT scope_key, last_rev, last_seq, updated_at FROM sync_cursors WHERE scope_key = ?",
  );
  const upsertCursorStmt = store.prepare<
    [string, number | null, number | null, string],
    unknown
  >(
    "INSERT INTO sync_cursors (scope_key, last_rev, last_seq, updated_at) " +
      "VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(scope_key) DO UPDATE SET " +
      "  last_rev = excluded.last_rev, " +
      "  last_seq = excluded.last_seq, " +
      "  updated_at = excluded.updated_at",
  );

  // Build the family-specific upsert statement. Replaces the full row (used when
  // an incoming delta wins, or on a fresh insert).
  function buildUpsertStmt(family: SyncFamily) {
    const meta = FAMILY_TABLES[family];
    const extra = meta.extraColumns;
    const cols = [
      meta.idColumn,
      meta.scopeColumn,
      "org_id",
      ...extra,
      "rev",
      "deleted_at",
      "payload_json",
      "request_id",
      "updated_at",
    ];
    const placeholders = cols.map(() => "?").join(", ");
    const updates = cols
      .filter((c) => c !== meta.idColumn)
      .map((c) => `  ${c} = excluded.${c}`)
      .join(", ");
    return store.prepare<UpsertBind, unknown>(
      `INSERT INTO ${meta.table} (${cols.join(", ")}) VALUES (${placeholders}) ` +
        `ON CONFLICT(${meta.idColumn}) DO UPDATE SET ${updates}`,
    );
  }
  const upsertStmts: Record<SyncFamily, Statement<UpsertBind, unknown>> = {
    task: buildUpsertStmt("task"),
    approval: buildUpsertStmt("approval"),
    schedule: buildUpsertStmt("schedule"),
  };

  // Adopt the server rev for an existing local-unsynced echo WITHOUT rewriting
  // the payload (the local edit is the canonical source). Per family.
  type AdoptRevBind = [number, number | null, string, string];
  function buildAdoptRevStmt(family: SyncFamily) {
    const meta = FAMILY_TABLES[family];
    return store.prepare<AdoptRevBind, unknown>(
      `UPDATE ${meta.table} SET rev = ?, deleted_at = ?, updated_at = ? WHERE ${meta.idColumn} = ?`,
    );
  }
  const adoptRevStmts: Record<SyncFamily, Statement<AdoptRevBind, unknown>> = {
    task: buildAdoptRevStmt("task"),
    approval: buildAdoptRevStmt("approval"),
    schedule: buildAdoptRevStmt("schedule"),
  };

  function deleteStmt(family: SyncFamily) {
    const meta = FAMILY_TABLES[family];
    return store.prepare<[string], unknown>(
      `DELETE FROM ${meta.table} WHERE ${meta.idColumn} = ?`,
    );
  }
  const deleteStmts: Record<SyncFamily, Statement<[string], unknown>> = {
    task: deleteStmt("task"),
    approval: deleteStmt("approval"),
    schedule: deleteStmt("schedule"),
  };

  function runUpsert(
    family: SyncFamily,
    row: {
      entityId: string;
      scopeKey: string;
      orgId: string;
      rev: number | null;
      deletedAt: number | null;
      requestId: string | null;
      payload: Readonly<Record<string, unknown>>;
      updatedAt: string;
    },
  ): void {
    const extra = extraColumnValues(family, row.payload);
    const payloadJson = JSON.stringify(row.payload);
    const bind: (string | number | null)[] = [
      row.entityId,
      row.scopeKey,
      row.orgId,
      ...extra.values,
      row.rev,
      row.deletedAt,
      payloadJson,
      row.requestId,
      row.updatedAt,
    ];
    upsertStmts[family].run(...bind);
  }

  function applyOneRow(
    family: SyncFamily,
    incoming: ApplyDeltaRow,
    timestamp: string,
  ): ApplyOutcome {
    const existing = selectByIdStmts[family].get(incoming.entityId);

    // 1. No local row.
    if (existing === undefined) {
      if (incoming.deletedAt !== null) {
        // Tombstone for a row we never had — nothing to delete; record cursor
        // progress only (no insert of a tombstoned ghost).
        return "ignored_stale";
      }
      runUpsert(family, {
        entityId: incoming.entityId,
        scopeKey: incoming.scopeKey,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId,
        payload: incoming.payload,
        updatedAt: timestamp,
      });
      return "inserted";
    }

    // 2. Local row with NO rev (a local unsynced edit).
    if (existing.rev === null) {
      // 2a. Echo: same request_id → adopt the server rev, keep local payload.
      if (
        incoming.requestId !== null &&
        existing.request_id === incoming.requestId
      ) {
        adoptRevStmts[family].run(
          incoming.rev,
          incoming.deletedAt,
          timestamp,
          incoming.entityId,
        );
        return "adopted_echo";
      }
      // 2b. A different unsynced local edit. Keep it (outbox will push it);
      // ignore the stale pull (do NOT clobber unsynced local work, contract §5).
      return "ignored_unsynced_local";
    }

    // 3. Local row WITH a rev — compare.
    if (incoming.rev > existing.rev) {
      if (incoming.deletedAt !== null) {
        deleteStmts[family].run(incoming.entityId);
        return "deleted";
      }
      runUpsert(family, {
        entityId: incoming.entityId,
        scopeKey: incoming.scopeKey,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId ?? existing.request_id,
        payload: incoming.payload,
        updatedAt: timestamp,
      });
      return "updated";
    }
    // incoming.rev <= existing.rev → idempotent re-apply / stale; ignore.
    return "ignored_stale";
  }

  async function applyDelta(
    family: SyncFamily,
    rows: readonly ApplyDeltaRow[],
  ): Promise<Result<ApplyDeltaResult, HarnessError>> {
    const timestamp = now();
    const outcomes: ApplyOutcome[] = [];
    try {
      store.transaction(() => {
        for (const row of rows) {
          if (row.family !== family) {
            throw new Error(
              `applyDelta family mismatch: expected ${family}, got ${row.family} (${row.entityId})`,
            );
          }
          outcomes.push(applyOneRow(family, row, timestamp));
        }
      });
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "sync_store.applyDelta" }));
    }
    return ok({ outcomes });
  }

  async function upsertLocal(
    row: UpsertLocalRow,
  ): Promise<Result<void, HarnessError>> {
    const timestamp = now();
    try {
      // Local write: rev stays NULL (server assigns on accept), no tombstone.
      runUpsert(row.family, {
        entityId: row.entityId,
        scopeKey: row.scopeKey,
        orgId: row.orgId,
        rev: null,
        deletedAt: null,
        requestId: row.requestId,
        payload: row.payload,
        updatedAt: timestamp,
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "sync_store.upsertLocal" }),
      );
    }
    return ok(undefined);
  }

  async function getRow(
    family: SyncFamily,
    entityId: string,
  ): Promise<Result<LocalSyncRow | null, HarnessError>> {
    let row: SyncDbRow | undefined;
    try {
      row = selectByIdStmts[family].get(entityId);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "sync_store.getRow" }));
    }
    if (row === undefined) return ok(null);
    return parseRow(family, row);
  }

  async function listByScope(
    family: SyncFamily,
    scopeKey: string,
  ): Promise<Result<readonly LocalSyncRow[], HarnessError>> {
    let rows: readonly SyncDbRow[];
    try {
      rows = selectLiveByScopeStmts[family].all(scopeKey);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "sync_store.listByScope" }),
      );
    }
    const out: LocalSyncRow[] = [];
    for (const row of rows) {
      const parsed = parseRow(family, row);
      if (parsed.isErr()) return err(parsed.error);
      out.push(parsed.value);
    }
    return ok(out);
  }

  async function getCursor(
    scopeKey: string,
  ): Promise<Result<SyncCursorRecord | null, HarnessError>> {
    let row: CursorDbRow | undefined;
    try {
      row = selectCursorStmt.get(scopeKey);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "sync_store.getCursor" }));
    }
    if (row === undefined) return ok(null);
    const parsed = SyncCursorSchema.safeParse({
      scopeKey: row.scope_key,
      lastRev: row.last_rev,
      lastSeq: row.last_seq,
      updatedAt: row.updated_at,
    });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return err({
        kind: "validation_error",
        path: first
          ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
          : [],
        message: `corrupt sync_cursors row at ${row.scope_key}: ${
          first ? first.message : "invalid row"
        }`,
      });
    }
    return ok(parsed.data);
  }

  async function setCursor(
    input: SetCursorInput,
  ): Promise<Result<void, HarnessError>> {
    const timestamp = now();
    try {
      upsertCursorStmt.run(
        input.scopeKey,
        input.lastRev ?? null,
        input.lastSeq ?? null,
        timestamp,
      );
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "sync_store.setCursor" }));
    }
    return ok(undefined);
  }

  return {
    applyDelta,
    upsertLocal,
    getRow,
    listByScope,
    getCursor,
    setCursor,
  };
}
