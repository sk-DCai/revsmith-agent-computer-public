// Forward-only SQL migration runner for the local-state DB.
//
// DP-05-d (LOCKED): never DROP, never ALTER without a new NNNN_<name>.sql file.
// DP-05-h: tests use os.tmpdir + before/after each.
// R8 (first-run atomicity): each migration runs inside its own transaction,
// and the `_schema_migrations` row is written in the SAME transaction. If a
// migration throws partway, no rows are written and the next open retries
// cleanly against the original (empty) DB state.
// R9 (validation at the seam): every row Statement.all/iterate ever yields
// across this package must be Zod-validated by its caller before crossing the
// public port boundary - that includes the `_schema_migrations` reads here.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../../runtime/errors.js";
import { toStorageHarnessError } from "../errors.js";
import type { SqliteStore } from "../sqlite-store.js";

export const LOCAL_STATE_SCHEMA_VERSION = 4;

export interface LocalStateMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const INITIAL_SCHEMA_SQL = `
CREATE TABLE agent_run_events (
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  event_id         TEXT    NOT NULL,
  workflow_run_id  TEXT,
  type             TEXT    NOT NULL,
  source           TEXT    NOT NULL,
  created_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  PRIMARY KEY (agent_run_id, seq)
);
CREATE UNIQUE INDEX idx_agent_run_events_event_id ON agent_run_events(event_id);
CREATE INDEX idx_agent_run_events_created_at ON agent_run_events(created_at);

CREATE TABLE result_refs (
  ref_id                TEXT PRIMARY KEY,
  agent_run_id          TEXT    NOT NULL,
  storage_kind          TEXT    NOT NULL,
  storage_json          TEXT    NOT NULL,
  media_type            TEXT,
  byte_size             INTEGER,
  preview_text          TEXT,
  preview_kind          TEXT    NOT NULL,
  redaction_status      TEXT    NOT NULL,
  provenance_json       TEXT    NOT NULL,
  promotion_state       TEXT    NOT NULL,
  created_at            TEXT    NOT NULL,
  local_body_deleted_at TEXT
);
CREATE INDEX idx_result_refs_run ON result_refs(agent_run_id);

CREATE TABLE result_ref_bodies (
  ref_id     TEXT PRIMARY KEY REFERENCES result_refs(ref_id) ON DELETE CASCADE,
  bytes      BLOB NOT NULL,
  media_type TEXT,
  written_at TEXT NOT NULL
);

CREATE TABLE preview_cache (
  cache_key   TEXT PRIMARY KEY,
  bytes       BLOB NOT NULL,
  media_type  TEXT,
  expires_at  TEXT,
  accessed_at TEXT NOT NULL,
  byte_size   INTEGER NOT NULL
);
CREATE INDEX idx_preview_cache_expires_at ON preview_cache(expires_at);
CREATE INDEX idx_preview_cache_accessed_at ON preview_cache(accessed_at);

CREATE TABLE replay_snapshots (
  agent_run_id  TEXT    NOT NULL,
  seq           INTEGER NOT NULL,
  snapshot_json TEXT    NOT NULL,
  created_at    TEXT    NOT NULL,
  PRIMARY KEY (agent_run_id, seq)
);

CREATE TABLE projection_queue (
  item_id          TEXT PRIMARY KEY,
  item_kind        TEXT    NOT NULL,
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  idempotency_key  TEXT    NOT NULL UNIQUE,
  payload_json     TEXT    NOT NULL,
  enqueued_at      TEXT    NOT NULL
);
CREATE INDEX idx_projection_queue_order ON projection_queue(agent_run_id, seq, enqueued_at);

CREATE TABLE audit_purge_log (
  purge_id    TEXT PRIMARY KEY,
  class_name  TEXT NOT NULL,
  rows_purged INTEGER NOT NULL,
  purged_at   TEXT NOT NULL,
  reason      TEXT
);

CREATE TABLE shell_logs (
  log_id       TEXT PRIMARY KEY,
  agent_run_id TEXT    NOT NULL,
  seq          INTEGER NOT NULL,
  created_at   TEXT    NOT NULL,
  payload_json TEXT    NOT NULL
);
CREATE INDEX idx_shell_logs_run ON shell_logs(agent_run_id, seq);
CREATE INDEX idx_shell_logs_created_at ON shell_logs(created_at);
`;

// P1 (message-persistence rebuild): SQLite `messages` read model. This const is
// the runtime DDL the migration runner applies for version 2; it is kept
// byte-identical to the DDL in `0002_messages.sql` (same convention 0001 follows
// with INITIAL_SCHEMA_SQL — the package ships TS source, not bundled .sql files,
// so the runner cannot read the .sql at runtime).
//
// Subset of the Convex `messages` shape (contract §6). Insert-only / UPSERT —
// messages are immutable, so NO `rev` and NO tombstone columns (P3 adds those
// for mutable entities). `commit_seq` is nullable; P2 populates it.
export const MESSAGES_SCHEMA_SQL = `
CREATE TABLE messages (
  message_id          TEXT PRIMARY KEY,
  conversation_id     TEXT    NOT NULL,
  org_id              TEXT    NOT NULL,
  employee_id         TEXT,
  task_id             TEXT,
  agent_run_id        TEXT,
  role                TEXT    NOT NULL,
  kind                TEXT    NOT NULL,
  channel             TEXT    NOT NULL DEFAULT 'dashboard',
  content             TEXT    NOT NULL,
  ui_parts_json       TEXT    NOT NULL,
  request_id          TEXT,
  external_message_id TEXT,
  commit_seq          INTEGER,
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);
CREATE UNIQUE INDEX idx_messages_conv_request ON messages(conversation_id, request_id)
  WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX idx_messages_conv_external ON messages(conversation_id, external_message_id)
  WHERE external_message_id IS NOT NULL;
CREATE INDEX idx_messages_run ON messages(agent_run_id, commit_seq);
`;

// Cutover C6 (v3 `message_cursor`): the per-conversation message-pull cursor.
// This is the slim survivor of the deleted mutable-entity delta sync: the
// insert-only message pull (the ONLY retained pull —
// message-persistence-and-memory-changes.md §5) advances `last_seq` here so it
// only fetches inserts it does not already have. `MessageCursorStore`
// reads/writes this table.
//
// `last_rev` is retained nullable for the row shape but is never set
// post-cutover (the mutable families that used it are gone). The dropped
// mutable-mirror tables (`sync_tasks`/`sync_approvals`/`sync_schedules`) that
// formerly shared this migration are deleted — tasks/approvals/schedules are
// read live from Convex (C1) and written directly to Convex (C2/C3).
//
// Kept byte-identical to `0003_message_cursor.sql` (same convention the v1/v2
// consts follow — the package ships TS source, not bundled .sql).
export const MESSAGE_CURSOR_SCHEMA_SQL = `
CREATE TABLE sync_cursors (
  scope_key   TEXT PRIMARY KEY,
  last_rev    INTEGER,
  last_seq    INTEGER,
  updated_at  TEXT    NOT NULL
);
`;

// P5 (Projection-queue retention): dead-letter quarantine for the outbox. A
// corrupt / unparseable `projection_queue` row used to fail the WHOLE flush
// batch and remain at the head of the FIFO, blocking ALL projection for that DB
// on every subsequent flush — forever, with no observability. `flush()` now
// moves the single corrupt row OUT of the hot path into this table and proceeds
// with the rest of the batch; the dead-row count is the observability counter
// surfaced through the retention audit (`audit_purge_log` class
// `projection_queue_dead`). Same columns as `projection_queue` plus quarantine
// metadata, with NO UNIQUE on idempotency_key (a re-enqueue of a logically
// identical item must still be allowed in the live queue, and multiple dead
// copies must not collide).
//
// Kept byte-identical to `0004_projection_dead.sql` (same convention the v1/v2/v3
// consts follow — the package ships TS source, not bundled .sql). Exported so the
// SQL/const drift guard (sql-drift.test.ts + scripts/check-sql-drift.mjs) can pair it.
export const PROJECTION_DEAD_SCHEMA_SQL = `
CREATE TABLE projection_queue_dead (
  item_id          TEXT PRIMARY KEY,
  item_kind        TEXT    NOT NULL,
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  idempotency_key  TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  enqueued_at      TEXT    NOT NULL,
  dead_reason      TEXT    NOT NULL,
  dead_at          TEXT    NOT NULL
);
CREATE INDEX idx_projection_queue_dead_at ON projection_queue_dead(dead_at);
`;

/**
 * Ordered, append-only migration list. To add a migration:
 *   1. Drop NNNN_<name>.sql in this directory.
 *   2. Append `{ version: N, name, sql: <inline const> }` here.
 *   3. Bump LOCAL_STATE_SCHEMA_VERSION.
 * Never reorder, never remove an entry.
 */
export const MIGRATIONS: readonly LocalStateMigration[] = [
  { version: 1, name: "init", sql: INITIAL_SCHEMA_SQL },
  { version: 2, name: "messages", sql: MESSAGES_SCHEMA_SQL },
  { version: 3, name: "message_cursor", sql: MESSAGE_CURSOR_SCHEMA_SQL },
  { version: 4, name: "projection_dead", sql: PROJECTION_DEAD_SCHEMA_SQL },
];

/**
 * T4 (SQL/const drift guard): the canonical pairing between each reviewable
 * `.sql` file and the inline TS const the runtime actually applies. Both sides
 * are hand-maintained (the `.sql` carries its DP-05 review notes, the const
 * carries its runtime TS docs), so they are NOT byte-identical as files — but
 * their DDL MUST match once SQL comments and blank-line runs are normalized.
 *
 * `scripts/check-sql-drift.mjs` (a hard gate in this package's `typecheck`
 * script, so it runs in the normal CI path — not only the test runner) and the
 * defense-in-depth `__tests__/sql-drift.test.ts` both compare these pairs via
 * the shared `migrations/sql-drift-check.mjs` normaliser. If you edit one side,
 * edit the other or the build fails.
 */
export const SCHEMA_DDL_SOURCES: readonly {
  readonly version: number;
  readonly sqlFile: string;
  readonly inlineConst: string;
}[] = [
  { version: 1, sqlFile: "0001_init.sql", inlineConst: INITIAL_SCHEMA_SQL },
  { version: 2, sqlFile: "0002_messages.sql", inlineConst: MESSAGES_SCHEMA_SQL },
  {
    version: 3,
    sqlFile: "0003_message_cursor.sql",
    inlineConst: MESSAGE_CURSOR_SCHEMA_SQL,
  },
  {
    version: 4,
    sqlFile: "0004_projection_dead.sql",
    inlineConst: PROJECTION_DEAD_SCHEMA_SQL,
  },
];

const SchemaMigrationRowSchema = z.object({
  version: z.number().int().nonnegative(),
});

function ensureMigrationsTable(store: SqliteStore): void {
  store.exec(
    "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
      "  version    INTEGER PRIMARY KEY," +
      "  applied_at TEXT NOT NULL" +
      ") WITHOUT ROWID;",
  );
}

function readAppliedVersions(store: SqliteStore): Set<number> {
  const stmt = store.prepare<[], unknown>(
    "SELECT version FROM _schema_migrations",
  );
  const rows = stmt.all();
  const applied = new Set<number>();
  for (const row of rows) {
    // R9: every row crossing back into TS lands gets Zod-validated; we never
    // `as` cast.
    const parsed = SchemaMigrationRowSchema.safeParse(row);
    if (!parsed.success) {
      throw new Error(
        `_schema_migrations row failed validation: ${parsed.error.message}`,
      );
    }
    applied.add(parsed.data.version);
  }
  return applied;
}

export interface RunMigrationsResult {
  readonly applied: number;
}

/**
 * Apply every pending migration in ascending version order. Idempotent: a
 * second call after a clean apply returns `{ applied: 0 }`. Each migration
 * runs in its own transaction; the `_schema_migrations` row is inserted in
 * the SAME transaction so partial state is impossible.
 */
export function runMigrations(
  store: SqliteStore,
): Result<RunMigrationsResult, HarnessError> {
  try {
    ensureMigrationsTable(store);
    const applied = readAppliedVersions(store);
    let appliedCount = 0;
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      store.transaction((tx) => {
        tx.exec(migration.sql);
        const insert = tx.prepare<[number, string], unknown>(
          "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
        );
        insert.run(migration.version, new Date().toISOString());
      });
      appliedCount += 1;
    }
    return ok({ applied: appliedCount });
  } catch (caught) {
    return err(toStorageHarnessError(caught, { op: "runMigrations" }));
  }
}
