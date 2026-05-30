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

export const LOCAL_STATE_SCHEMA_VERSION = 6;

export interface LocalStateMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const INITIAL_SCHEMA_SQL = `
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
const MESSAGES_SCHEMA_SQL = `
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

// P3 (mutable-entity delta sync): SQLite mirror tables for the user's own
// conversations' tasks/approvals/schedules, plus the per-scope `sync_cursors`.
// Unlike `messages` (insert-only, v2) these carry `rev` + `deleted_at` so the
// delta apply rule can resolve last-write-by-rev and propagate tombstones
// (contract §5). Kept byte-identical to `0003_sync_mirror.sql` (same convention
// the v1/v2 consts follow — the package ships TS source, not bundled .sql).
//
// Derived counters (approvalCount / pendingApprovalCount / subTaskCount) are
// deliberately NOT columns: they are server-recomputed projections, never
// synced (contract §5). `request_id` is the echo-dedupe key for local-origin
// rows pushed up then pulled back through Convex.
const SYNC_MIRROR_SCHEMA_SQL = `
CREATE TABLE sync_tasks (
  task_id         TEXT PRIMARY KEY,
  conversation_id TEXT    NOT NULL,
  org_id          TEXT    NOT NULL,
  status          TEXT    NOT NULL,
  title           TEXT,
  description     TEXT,
  rev             INTEGER,
  deleted_at      INTEGER,
  payload_json    TEXT    NOT NULL,
  request_id      TEXT,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX idx_sync_tasks_conv ON sync_tasks(conversation_id, updated_at);
CREATE UNIQUE INDEX idx_sync_tasks_conv_request ON sync_tasks(conversation_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_approvals (
  approval_id     TEXT PRIMARY KEY,
  conversation_id TEXT    NOT NULL,
  task_id         TEXT,
  org_id          TEXT    NOT NULL,
  status          TEXT    NOT NULL,
  rev             INTEGER,
  deleted_at      INTEGER,
  payload_json    TEXT    NOT NULL,
  request_id      TEXT,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX idx_sync_approvals_conv ON sync_approvals(conversation_id, updated_at);
CREATE UNIQUE INDEX idx_sync_approvals_conv_request ON sync_approvals(conversation_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_schedules (
  schedule_id     TEXT PRIMARY KEY,
  employee_id     TEXT    NOT NULL,
  org_id          TEXT    NOT NULL,
  is_active       INTEGER NOT NULL,
  rev             INTEGER,
  deleted_at      INTEGER,
  payload_json    TEXT    NOT NULL,
  request_id      TEXT,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX idx_sync_schedules_emp ON sync_schedules(employee_id, updated_at);
CREATE UNIQUE INDEX idx_sync_schedules_emp_request ON sync_schedules(employee_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE TABLE sync_cursors (
  scope_key   TEXT PRIMARY KEY,
  last_rev    INTEGER,
  last_seq    INTEGER,
  updated_at  TEXT    NOT NULL
);
`;

// P5 (memory sync mirror): SQLite mirror tables for the active org+employee's
// memory — a base row table, an FTS5 lexical index, and a sqlite-vec vector
// index — so desktop recall is local-first and offline-capable (contract §5;
// memory-and-tasks.md "Recall execution"). Memory is a MUTABLE synced entity on
// the same delta path as tasks/approvals/schedules (`rev` + `deleted_at`), plus
// the embedding lifecycle + facet columns recall needs.
//
// The three tables are kept consistent by EXPLICIT writes in `applyMemoryRow`
// (all three in one transaction), NOT triggers, so the apply is unit-testable
// (P5 doc Risk 2b). A `memory_vec` row exists ONLY when `embedding_status =
// 'ready'` and a vector is present; a tombstone removes from all three.
//
// Kept byte-identical to the CREATE statements in `0004_memory_mirror.sql`
// (same convention v1/v2/v3 follow — the package ships TS source, not bundled
// .sql). The `vec0`/`fts5` virtual tables require sqlite-vec + an FTS5-compiled
// SQLite build loaded BEFORE this migration runs (see createSqliteStore).
const MEMORY_MIRROR_SCHEMA_SQL = `
CREATE TABLE memory_items (
  memory_id         TEXT PRIMARY KEY,      -- Convex Id after sync, or local uuid pre-sync
  org_id            TEXT    NOT NULL,
  employee_id       TEXT    NOT NULL,      -- AI-employee retrieval axis (with org_id)
  workspace_id      TEXT,                  -- facet (slug string, nullable)
  channel           TEXT,                  -- facet (nullable / explicit per facet rules)
  type              TEXT    NOT NULL,      -- fact | preference | procedure | rule | context
  category          TEXT,                  -- business | preferences | people (user grouping)
  content           TEXT    NOT NULL,
  variants_json     TEXT,                  -- JSON array of alternate phrasings (FTS5 indexed)
  confidence        REAL    NOT NULL,
  pinned_by_user    INTEGER NOT NULL DEFAULT 0,
  superseded_at     TEXT,                  -- ISO ms-string; non-null = superseded (filtered out)
  embedding_status  TEXT,                  -- pending | ready | failed
  embedding_version INTEGER,
  rev               INTEGER,               -- server-assigned monotonic rev; NULL = local unsynced edit
  deleted_at        INTEGER,               -- tombstone (server ms); NULL = live row
  updated_at        TEXT    NOT NULL,
  last_confirmed_at TEXT,
  payload_json      TEXT    NOT NULL,      -- full renderable product slice for the memory tab
  request_id        TEXT                   -- local-origin echo-dedupe key; NULL for cloud-origin
);
CREATE INDEX idx_memory_emp_active ON memory_items(employee_id, deleted_at, updated_at);
CREATE UNIQUE INDEX idx_memory_emp_request ON memory_items(employee_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE VIRTUAL TABLE memory_fts USING fts5(
  content, variants, content='memory_items', content_rowid='rowid'
);
`;

// The `memory_vec` vec0 virtual table is created SEPARATELY (not in the v4
// migration body) by `ensureMemoryVecTable`, gated on the sqlite-vec extension
// actually loading. This keeps the always-run migration (the FTS5 lexical floor
// + base rows) from failing the whole DB open on a platform where the native
// extension is missing (P5 doc: "if sqlite-vec cannot load, gate the vector
// path — the FTS5 path + apply-transaction MUST be real"). The statement is
// `IF NOT EXISTS` so it is idempotent across reopens.
const MEMORY_VEC_TABLE_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
  memory_id TEXT PRIMARY KEY, embedding float[1536]
);
`;

/**
 * Create the `memory_vec` vec0 table when (and only when) the sqlite-vec
 * extension is loaded. Idempotent. Returns whether the table now exists (true
 * when the extension loaded and the create succeeded; false when the extension
 * is unavailable — recall then degrades to the FTS5 lexical floor only).
 *
 * Call this AFTER `runMigrations` on every open (the base v4 tables come from
 * the migration; this completes the trio when vectors are available).
 */
export function ensureMemoryVecTable(store: SqliteStore): boolean {
  if (!store.vectorExtensionLoaded()) return false;
  try {
    store.exec(MEMORY_VEC_TABLE_SQL);
    return true;
  } catch {
    return false;
  }
}

// P6 (task system: signal-driven promotion + task digests): SQLite-local
// two-phase digest flow. `task_digest_drafts` is the STRUCTURAL draft written
// at task.endedAt (no LLM → immediate local UI record). `digest_jobs` is the
// fill-job status table (queued | running | failed | done) with BOUNDED retry
// `attempts`. A failed/permanently-failing fill leaves the draft + a `failed`
// job here and NEVER writes a partial Convex digest (memory-and-tasks.md "Task
// digests (LOCKED — final-only)"). Kept byte-identical to the CREATE statements
// in `0005_task_digests.sql` (the package ships TS source, not bundled .sql).
const TASK_DIGESTS_SCHEMA_SQL = `
CREATE TABLE task_digest_drafts (
  task_id         TEXT PRIMARY KEY,
  conversation_id TEXT,
  trigger_type    TEXT,
  started_at      TEXT,
  ended_at        TEXT,
  outcome         TEXT,
  apps_json       TEXT,
  entities_json   TEXT,
  artifacts_json  TEXT,
  created_at      TEXT NOT NULL
);

CREATE TABLE digest_jobs (
  job_id     TEXT PRIMARY KEY,
  task_id    TEXT    NOT NULL,
  status     TEXT    NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT    NOT NULL
);
CREATE INDEX idx_digest_jobs_status ON digest_jobs(status, updated_at);
CREATE INDEX idx_digest_jobs_task ON digest_jobs(task_id);
`;

// P7 (entity graph mirror): SQLite mirror tables for the ORG-shared entity graph
// (entities + memory↔entity links + entity↔entity relations + the precomputed
// lookup) so OFFLINE recall has the graph floor (memory-and-tasks.md "Graph as
// the third RRF stream"). Org-scoped (the graph is shared across AI employees —
// Scope model LOCKED), unlike the employee-scoped memory mirror. Mutable synced
// (`rev` + `deleted_at`). `weight` is server-DERIVED and recomputed locally — it
// is NOT a last-write field on the delta DTO. Kept byte-identical to the CREATE
// statements in `0006_entity_graph.sql` (same convention v1-v5 follow — the
// package ships TS source, not bundled .sql).
const ENTITY_GRAPH_SCHEMA_SQL = `
CREATE TABLE graph_entities (
  entity_id        TEXT PRIMARY KEY,      -- Convex Id after sync, or local uuid pre-sync
  org_id           TEXT    NOT NULL,
  type             TEXT    NOT NULL,      -- customer | person | deal | ... | file
  name             TEXT    NOT NULL,
  normalized_name  TEXT    NOT NULL,      -- dedupe key
  aliases_json     TEXT,                  -- JSON array of alternate names
  metadata_json    TEXT,                  -- JSON object of tool-output fields
  rev              INTEGER,               -- server-assigned monotonic rev; NULL = local unsynced
  deleted_at       INTEGER,               -- tombstone (server ms); NULL = live row
  updated_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  request_id       TEXT
);
CREATE INDEX idx_graph_entities_org ON graph_entities(org_id, deleted_at);
CREATE INDEX idx_graph_entities_dedupe ON graph_entities(org_id, type, normalized_name);

CREATE TABLE graph_links (
  link_id          TEXT PRIMARY KEY,
  org_id           TEXT    NOT NULL,
  memory_id        TEXT    NOT NULL,
  entity_id        TEXT    NOT NULL,
  relation         TEXT    NOT NULL,      -- about | applies_to | derived_from | supersedes
  weight           REAL    NOT NULL DEFAULT 0,  -- DERIVED (recomputed locally), not a last-write
  rev              INTEGER,
  deleted_at       INTEGER,
  updated_at       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  request_id       TEXT
);
CREATE INDEX idx_graph_links_org ON graph_links(org_id, deleted_at);
CREATE INDEX idx_graph_links_entity ON graph_links(entity_id);
CREATE INDEX idx_graph_links_memory ON graph_links(memory_id);

CREATE TABLE graph_relations (
  relation_id          TEXT PRIMARY KEY,
  org_id               TEXT    NOT NULL,
  from_entity_id       TEXT    NOT NULL,
  to_entity_id         TEXT    NOT NULL,
  relation             TEXT    NOT NULL,  -- works_at | reports_to | ... | related_to
  weight               REAL    NOT NULL DEFAULT 0,  -- DERIVED (evidence count), not a last-write
  source_message_ids_json TEXT,           -- JSON array (evidence the weight derives from)
  stale                INTEGER NOT NULL DEFAULT 0,  -- 1 = invalidated by a supersession cascade
  rev                  INTEGER,
  deleted_at           INTEGER,
  updated_at           TEXT    NOT NULL,
  payload_json         TEXT    NOT NULL,
  request_id           TEXT
);
CREATE INDEX idx_graph_relations_org ON graph_relations(org_id, deleted_at);
CREATE INDEX idx_graph_relations_from ON graph_relations(from_entity_id);
CREATE INDEX idx_graph_relations_to ON graph_relations(to_entity_id);

CREATE TABLE graph_lookup (
  entity_id   TEXT PRIMARY KEY,           -- precomputed entityId -> top-K memoryIds
  org_id      TEXT    NOT NULL,
  entries_json TEXT   NOT NULL,           -- JSON [{memoryId, weight}], best-first
  rev         INTEGER,
  deleted_at  INTEGER,
  updated_at  TEXT    NOT NULL,
  payload_json TEXT   NOT NULL,
  request_id  TEXT
);
CREATE INDEX idx_graph_lookup_org ON graph_lookup(org_id, deleted_at);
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
  { version: 3, name: "sync_mirror", sql: SYNC_MIRROR_SCHEMA_SQL },
  { version: 4, name: "memory_mirror", sql: MEMORY_MIRROR_SCHEMA_SQL },
  { version: 5, name: "task_digests", sql: TASK_DIGESTS_SCHEMA_SQL },
  { version: 6, name: "entity_graph", sql: ENTITY_GRAPH_SCHEMA_SQL },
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
