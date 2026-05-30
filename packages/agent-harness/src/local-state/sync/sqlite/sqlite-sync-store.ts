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
  type GraphSyncFields,
  type LocalSyncRow,
  LocalSyncRowSchema,
  type LocalSyncStore,
  type MemorySyncFields,
  type SetCursorInput,
  type SyncCursorRecord,
  SyncCursorSchema,
  type SyncFamily,
  type UpsertLocalRow,
} from "../local-sync-store.js";
import {
  createMemoryMirror,
  type MemoryDbRow,
  type MemoryMirror,
} from "./memory-mirror.js";
import {
  createGraphMirror,
  type GraphDbRow,
  type GraphMirror,
} from "./graph-mirror.js";

// The single-table families (tasks/approvals/schedules) share the table-driven
// machinery below. Memory (three tables) and graph (four tables) are special —
// they are NOT in `FAMILY_TABLES` and are routed through `createMemoryMirror` /
// `createGraphMirror` instead.
type SingleTableFamily = Exclude<SyncFamily, "memory" | "graph">;
const SINGLE_TABLE_FAMILIES: readonly SingleTableFamily[] = [
  "task",
  "approval",
  "schedule",
];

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

const FAMILY_TABLES: Readonly<Record<SingleTableFamily, FamilyTable>> = {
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
  family: SingleTableFamily,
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

// Map a memory base-table row to the common `LocalSyncRow` shape. The
// `scopeKey` surfaced is the employeeId (the live-row index axis); the FTS5 +
// vector columns are NOT surfaced here — the canonical render source is
// `payload_json` (same convention as the other families).
function parseMemoryRow(
  row: MemoryDbRow,
): Result<LocalSyncRow, HarnessError> {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt memory sync payload_json at ${row.memory_id}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate = {
    family: "memory",
    entityId: row.memory_id,
    scopeKey: row.employee_id,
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
      message: `corrupt memory sync row at ${row.memory_id}: ${
        first ? first.message : "invalid row"
      }`,
    });
  }
  return ok(parsed.data);
}

// Map a graph mirror row to the common `LocalSyncRow` shape. The surfaced
// `scopeKey` is the orgId (the graph is org-shared — Scope model LOCKED). The
// canonical render source is `payload_json` (same convention as other families).
function parseGraphRow(row: GraphDbRow): Result<LocalSyncRow, HarnessError> {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt graph sync payload_json at ${row.entity_id}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate = {
    family: "graph",
    entityId: row.entity_id,
    scopeKey: row.org_id,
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
      message: `corrupt graph sync row at ${row.entity_id}: ${
        first ? first.message : "invalid row"
      }`,
    });
  }
  return ok(parsed.data);
}

function parseRow(
  family: SingleTableFamily,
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

  // The memory family mirrors three tables; the graph family mirrors four
  // (org-shared). Everything else is single-table.
  const memoryMirror: MemoryMirror = createMemoryMirror(store);
  const graphMirror: GraphMirror = createGraphMirror(store);
  const vectorEnabled = store.vectorExtensionLoaded();

  // Prepared SELECTs per single-table family (read the current local row by id).
  const selectByIdStmts: Record<
    SingleTableFamily,
    Statement<[string], SyncDbRow>
  > = {
    task: store.prepare<[string], SyncDbRow>(selectByIdSql(FAMILY_TABLES.task)),
    approval: store.prepare<[string], SyncDbRow>(
      selectByIdSql(FAMILY_TABLES.approval),
    ),
    schedule: store.prepare<[string], SyncDbRow>(
      selectByIdSql(FAMILY_TABLES.schedule),
    ),
  };
  const selectLiveByScopeStmts: Record<
    SingleTableFamily,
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
  function buildUpsertStmt(family: SingleTableFamily) {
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
  const upsertStmts: Record<SingleTableFamily, Statement<UpsertBind, unknown>> = {
    task: buildUpsertStmt("task"),
    approval: buildUpsertStmt("approval"),
    schedule: buildUpsertStmt("schedule"),
  };

  // Adopt the server rev for an existing local-unsynced echo WITHOUT rewriting
  // the payload (the local edit is the canonical source). Per family.
  type AdoptRevBind = [number, number | null, string, string];
  function buildAdoptRevStmt(family: SingleTableFamily) {
    const meta = FAMILY_TABLES[family];
    return store.prepare<AdoptRevBind, unknown>(
      `UPDATE ${meta.table} SET rev = ?, deleted_at = ?, updated_at = ? WHERE ${meta.idColumn} = ?`,
    );
  }
  const adoptRevStmts: Record<
    SingleTableFamily,
    Statement<AdoptRevBind, unknown>
  > = {
    task: buildAdoptRevStmt("task"),
    approval: buildAdoptRevStmt("approval"),
    schedule: buildAdoptRevStmt("schedule"),
  };

  function deleteStmt(family: SingleTableFamily) {
    const meta = FAMILY_TABLES[family];
    return store.prepare<[string], unknown>(
      `DELETE FROM ${meta.table} WHERE ${meta.idColumn} = ?`,
    );
  }
  const deleteStmts: Record<SingleTableFamily, Statement<[string], unknown>> = {
    task: deleteStmt("task"),
    approval: deleteStmt("approval"),
    schedule: deleteStmt("schedule"),
  };

  function runUpsert(
    family: SingleTableFamily,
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

  // Resolve the memory fields off an apply/upsert row, throwing if a `memory`
  // row arrives without them (a programmer error — the pull driver always
  // attaches them for the memory family).
  function requireMemoryFields(
    row: { entityId: string; memory?: MemorySyncFields },
  ): MemorySyncFields {
    if (row.memory === undefined) {
      throw new Error(
        `memory delta row ${row.entityId} is missing memory fields`,
      );
    }
    return row.memory;
  }

  // Memory apply — identical rev/echo/tombstone DECISION logic to applyOneRow,
  // but each write touches three tables via `memoryMirror`. Kept structurally
  // parallel so the LOCKED apply rule (contract §5) is enforced the same way for
  // every mutable family.
  function applyMemoryOneRow(
    incoming: ApplyDeltaRow,
    timestamp: string,
  ): ApplyOutcome {
    const memory = requireMemoryFields(incoming);
    const existing: MemoryDbRow | undefined = memoryMirror.selectById(
      incoming.entityId,
    );

    // 1. No local row.
    if (existing === undefined) {
      if (incoming.deletedAt !== null) return "ignored_stale";
      memoryMirror.upsert({
        memoryId: incoming.entityId,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId,
        updatedAt: timestamp,
        payload: incoming.payload,
        memory,
        vectorEnabled,
      });
      return "inserted";
    }

    // 2. Local row with NO rev (a local unsynced edit).
    if (existing.rev === null) {
      if (
        incoming.requestId !== null &&
        existing.request_id === incoming.requestId
      ) {
        // Echo: adopt the server rev, keep the LOCAL row (content/vector/fts).
        memoryMirror.adoptRev(
          incoming.entityId,
          incoming.rev,
          incoming.deletedAt,
          timestamp,
        );
        return "adopted_echo";
      }
      // A different unsynced local edit — do NOT clobber unsynced local work.
      return "ignored_unsynced_local";
    }

    // 3. Local row WITH a rev — compare.
    if (incoming.rev > existing.rev) {
      if (incoming.deletedAt !== null) {
        memoryMirror.delete(incoming.entityId, vectorEnabled);
        return "deleted";
      }
      memoryMirror.upsert({
        memoryId: incoming.entityId,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId ?? existing.request_id,
        updatedAt: timestamp,
        payload: incoming.payload,
        memory,
        vectorEnabled,
      });
      return "updated";
    }
    return "ignored_stale";
  }

  function requireGraphFields(
    row: { entityId: string; graph?: GraphSyncFields },
  ): GraphSyncFields {
    if (row.graph === undefined) {
      throw new Error(
        `graph delta row ${row.entityId} is missing graph fields`,
      );
    }
    return row.graph;
  }

  // Graph apply — identical rev/echo/tombstone DECISION logic to applyOneRow,
  // but each write targets one of FOUR org-shared graph tables via `graphMirror`
  // (keyed by `graph.kind`). Kept structurally parallel so the LOCKED apply rule
  // is enforced the same way for every mutable family.
  function applyGraphOneRow(
    incoming: ApplyDeltaRow,
    timestamp: string,
  ): ApplyOutcome {
    const graph = requireGraphFields(incoming);
    const existing: GraphDbRow | undefined = graphMirror.selectById(
      graph.kind,
      incoming.entityId,
    );

    if (existing === undefined) {
      if (incoming.deletedAt !== null) return "ignored_stale";
      graphMirror.upsert({
        rowId: incoming.entityId,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId,
        updatedAt: timestamp,
        payload: incoming.payload,
        graph,
      });
      return "inserted";
    }

    if (existing.rev === null) {
      if (
        incoming.requestId !== null &&
        existing.request_id === incoming.requestId
      ) {
        graphMirror.adoptRev(
          graph.kind,
          incoming.entityId,
          incoming.rev,
          incoming.deletedAt,
          timestamp,
        );
        return "adopted_echo";
      }
      return "ignored_unsynced_local";
    }

    if (incoming.rev > existing.rev) {
      if (incoming.deletedAt !== null) {
        graphMirror.delete(graph.kind, incoming.entityId);
        return "deleted";
      }
      graphMirror.upsert({
        rowId: incoming.entityId,
        orgId: incoming.orgId,
        rev: incoming.rev,
        deletedAt: incoming.deletedAt,
        requestId: incoming.requestId ?? existing.request_id,
        updatedAt: timestamp,
        payload: incoming.payload,
        graph,
      });
      return "updated";
    }
    return "ignored_stale";
  }

  function applyOneRow(
    family: SingleTableFamily,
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
          outcomes.push(
            family === "memory"
              ? applyMemoryOneRow(row, timestamp)
              : family === "graph"
                ? applyGraphOneRow(row, timestamp)
                : applyOneRow(family, row, timestamp),
          );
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
      if (row.family === "graph") {
        // The entity graph is ORG-shared and server-populated by the write pass;
        // the desktop never originates a graph row offline (it is downward-sync
        // only). Reject a local graph write explicitly.
        throw new Error("graph rows are server-populated; no local upsert");
      }
      if (row.family === "memory") {
        const memory = requireMemoryFields(row);
        // Wrap in a transaction so the three memory tables stay consistent.
        store.transaction(() => {
          memoryMirror.upsert({
            memoryId: row.entityId,
            orgId: row.orgId,
            rev: null,
            deletedAt: null,
            requestId: row.requestId,
            updatedAt: timestamp,
            payload: row.payload,
            memory,
            vectorEnabled,
          });
        });
      } else {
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
      }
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
    if (family === "memory") {
      let row: MemoryDbRow | undefined;
      try {
        row = memoryMirror.selectById(entityId);
      } catch (caught) {
        return err(toStorageHarnessError(caught, { op: "sync_store.getRow" }));
      }
      if (row === undefined) return ok(null);
      return parseMemoryRow(row);
    }
    if (family === "graph") {
      // The kind is not known from (family, id) alone, so probe each graph
      // table by id and return the first hit (ids are unique across kinds).
      try {
        for (const kind of ["entity", "link", "relation", "lookup"] as const) {
          const row = graphMirror.selectById(kind, entityId);
          if (row !== undefined) return parseGraphRow(row);
        }
      } catch (caught) {
        return err(toStorageHarnessError(caught, { op: "sync_store.getRow" }));
      }
      return ok(null);
    }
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
    if (family === "memory") {
      // Memory `scopeKey` is the employeeId (the live-row index is per-employee).
      let rows: readonly MemoryDbRow[];
      try {
        rows = memoryMirror.listLiveByEmployee(scopeKey);
      } catch (caught) {
        return err(
          toStorageHarnessError(caught, { op: "sync_store.listByScope" }),
        );
      }
      const out: LocalSyncRow[] = [];
      for (const row of rows) {
        const parsed = parseMemoryRow(row);
        if (parsed.isErr()) return err(parsed.error);
        out.push(parsed.value);
      }
      return ok(out);
    }
    if (family === "graph") {
      // The graph `scopeKey` is the orgId (org-shared). Return live rows across
      // all four graph tables for the org.
      const out: LocalSyncRow[] = [];
      try {
        for (const kind of ["entity", "link", "relation", "lookup"] as const) {
          for (const row of graphMirror.listLiveByOrg(kind, scopeKey)) {
            const parsed = parseGraphRow(row);
            if (parsed.isErr()) return err(parsed.error);
            out.push(parsed.value);
          }
        }
      } catch (caught) {
        return err(
          toStorageHarnessError(caught, { op: "sync_store.listByScope" }),
        );
      }
      return ok(out);
    }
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
