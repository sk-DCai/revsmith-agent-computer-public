// Vitest suite for the forward-only migration runner (Chunk 1).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toStorageHarnessError } from "../errors.js";
import {
  ensureMemoryVecTable,
  LOCAL_STATE_SCHEMA_VERSION,
  MIGRATIONS,
  runMigrations,
} from "../migrations/index.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-migrate-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function freshStore(): SqliteStore {
  return createSqliteStore({ dir: tmpDir });
}

function tableNames(store: SqliteStore): readonly string[] {
  const rows = store
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    )
    .all();
  return rows.map((r) => r.name);
}

describe("runMigrations", () => {
  it("applies all pending migrations on first run and reports the count", () => {
    const store = freshStore();
    try {
      const result = runMigrations(store);
      if (result.isErr()) {
        throw new Error(`runMigrations failed: ${JSON.stringify(result.error)}`);
      }
      expect(result.value.applied).toBe(MIGRATIONS.length);
    } finally {
      store.close();
    }
  });

  it("creates every Phase 05 table", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      const tables = tableNames(store);
      // The full whitelist DDL'd in 0001_init.sql:
      for (const expected of [
        "_schema_migrations",
        "agent_run_events",
        "audit_purge_log",
        "preview_cache",
        "projection_queue",
        "replay_snapshots",
        "result_ref_bodies",
        "result_refs",
        "shell_logs",
      ]) {
        expect(tables).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  it("is idempotent — a second call applies zero migrations", () => {
    const store = freshStore();
    try {
      const first = runMigrations(store);
      expect(first.isOk() && first.value.applied).toBe(MIGRATIONS.length);
      const second = runMigrations(store);
      expect(second.isOk() && second.value.applied).toBe(0);
    } finally {
      store.close();
    }
  });

  it("records every applied version in _schema_migrations", () => {
    const store = freshStore();
    try {
      const result = runMigrations(store);
      expect(result.isOk()).toBe(true);
      const rows = store
        .prepare<[], { version: number; applied_at: string }>(
          "SELECT version, applied_at FROM _schema_migrations ORDER BY version",
        )
        .all();
      expect(rows.map((r) => r.version)).toEqual(
        MIGRATIONS.map((m) => m.version),
      );
      for (const row of rows) {
        // applied_at is ISO-8601; parseable as a Date.
        expect(Number.isNaN(Date.parse(row.applied_at))).toBe(false);
      }
    } finally {
      store.close();
    }
  });

  it("survives a reopen of the DB with no further migrations applied", () => {
    const first = freshStore();
    const r1 = runMigrations(first);
    expect(r1.isOk()).toBe(true);
    first.close();

    const second = freshStore();
    try {
      const r2 = runMigrations(second);
      expect(r2.isOk() && r2.value.applied).toBe(0);
    } finally {
      second.close();
    }
  });

  it("exposes LOCAL_STATE_SCHEMA_VERSION equal to the latest entry", () => {
    const last = MIGRATIONS[MIGRATIONS.length - 1];
    expect(last).toBeDefined();
    if (last) {
      expect(LOCAL_STATE_SCHEMA_VERSION).toBe(last.version);
    }
  });

  // P1 (message-persistence rebuild): migration v2 adds the `messages` read
  // model. It must apply cleanly on a v1 DB and be idempotent.
  it("creates the v2 `messages` table", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      expect(tableNames(store)).toContain("messages");
    } finally {
      store.close();
    }
  });

  it("applies v2 on a DB that already has v1, then is idempotent", () => {
    // Simulate a DB that only has v1 applied (the state before this phase): run
    // ONLY migration 1, then run the full migration set and assert exactly the
    // pending v2 migration applies.
    const v1Only = freshStore();
    const onlyV1 = MIGRATIONS.filter((m) => m.version === 1);
    expect(onlyV1.length).toBe(1);
    try {
      // Apply v1 by hand using the same transaction shape runMigrations uses.
      v1Only.exec(
        "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
          "  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL" +
          ") WITHOUT ROWID;",
      );
      const v1 = onlyV1[0];
      if (!v1) throw new Error("v1 migration missing");
      v1Only.transaction((tx) => {
        tx.exec(v1.sql);
        tx.prepare(
          "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
        ).run(v1.version, new Date().toISOString());
      });
      // `messages` does not exist yet (it is a v2 table).
      expect(tableNames(v1Only)).not.toContain("messages");

      // Now run the full migration set: exactly the pending v2 migration applies.
      const applied = runMigrations(v1Only);
      expect(applied.isOk() && applied.value.applied).toBe(MIGRATIONS.length - 1);
      expect(tableNames(v1Only)).toContain("messages");

      // Re-running applies zero further migrations.
      const rerun = runMigrations(v1Only);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      v1Only.close();
    }
  });

  it("creates the messages dedupe indexes", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const indexes = store
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='messages' ORDER BY name",
        )
        .all()
        .map((r) => r.name);
      for (const expected of [
        "idx_messages_conv_external",
        "idx_messages_conv_request",
        "idx_messages_conversation",
        "idx_messages_run",
      ]) {
        expect(indexes).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  // P3 (mutable-entity delta sync): migration v3 adds the sync mirror tables
  // (tasks/approvals/schedules) + the per-scope `sync_cursors` table.
  it("creates the v3 sync mirror + cursor tables", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      const tables = tableNames(store);
      for (const expected of [
        "sync_tasks",
        "sync_approvals",
        "sync_schedules",
        "sync_cursors",
      ]) {
        expect(tables).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  it("v3 mirror tables carry rev + deleted_at columns (mutable-entity sync fields)", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      for (const table of ["sync_tasks", "sync_approvals", "sync_schedules"]) {
        const cols = store
          .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
          .all()
          .map((r) => r.name);
        expect(cols).toContain("rev");
        expect(cols).toContain("deleted_at");
        expect(cols).toContain("payload_json");
        expect(cols).toContain("request_id");
        // Derived counters are NEVER columns (server-recomputed, never synced).
        expect(cols).not.toContain("approval_count");
        expect(cols).not.toContain("pending_approval_count");
        expect(cols).not.toContain("sub_task_count");
      }
    } finally {
      store.close();
    }
  });

  it("v3 sync_cursors carries scope_key PK + last_rev + last_seq", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const cols = store
        .prepare<[], { name: string; pk: number }>("PRAGMA table_info(sync_cursors)")
        .all();
      const names = cols.map((c) => c.name);
      expect(names).toContain("scope_key");
      expect(names).toContain("last_rev");
      expect(names).toContain("last_seq");
      const pkCol = cols.find((c) => c.pk === 1);
      expect(pkCol?.name).toBe("scope_key");
    } finally {
      store.close();
    }
  });

  it("applies v3 on a DB that already has v1+v2, then is idempotent", () => {
    // Simulate a DB at v2 (state before this phase): apply only v1+v2 by hand,
    // then run the full set and assert exactly the pending v3 migration applies.
    const upToV2 = freshStore();
    const v1v2 = MIGRATIONS.filter((m) => m.version <= 2);
    expect(v1v2.length).toBe(2);
    try {
      upToV2.exec(
        "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
          "  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL" +
          ") WITHOUT ROWID;",
      );
      for (const m of v1v2) {
        upToV2.transaction((tx) => {
          tx.exec(m.sql);
          tx.prepare(
            "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
          ).run(m.version, new Date().toISOString());
        });
      }
      expect(tableNames(upToV2)).not.toContain("sync_tasks");

      // All migrations after v2 are pending (v3 sync mirror + v4 memory mirror).
      const applied = runMigrations(upToV2);
      expect(applied.isOk() && applied.value.applied).toBe(MIGRATIONS.length - 2);
      expect(tableNames(upToV2)).toContain("sync_tasks");
      expect(tableNames(upToV2)).toContain("sync_cursors");

      // Re-running applies zero further migrations (idempotent re-run).
      const rerun = runMigrations(upToV2);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      upToV2.close();
    }
  });

  // P5 (memory sync mirror): migration v4 adds `memory_items` + `memory_fts`,
  // and `ensureMemoryVecTable` adds `memory_vec` when sqlite-vec is loaded.
  it("creates the v4 memory_items + memory_fts tables", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      const tables = tableNames(store);
      expect(tables).toContain("memory_items");
      expect(tables).toContain("memory_fts");
    } finally {
      store.close();
    }
  });

  it("ensureMemoryVecTable creates memory_vec (when sqlite-vec loaded) + is idempotent", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const created = ensureMemoryVecTable(store);
      // The extension loads in this test env (createSqliteStore loads it).
      expect(store.vectorExtensionLoaded()).toBe(true);
      expect(created).toBe(true);
      expect(tableNames(store)).toContain("memory_vec");
      // Idempotent re-run (CREATE ... IF NOT EXISTS).
      expect(ensureMemoryVecTable(store)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("v4 memory_items carries the lifecycle + sync columns", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const cols = store
        .prepare<[], { name: string }>("PRAGMA table_info(memory_items)")
        .all()
        .map((r) => r.name);
      for (const expected of [
        "memory_id",
        "org_id",
        "employee_id",
        "workspace_id",
        "channel",
        "type",
        "category",
        "content",
        "variants_json",
        "confidence",
        "pinned_by_user",
        "superseded_at",
        "embedding_status",
        "embedding_version",
        "rev",
        "deleted_at",
        "updated_at",
        "last_confirmed_at",
        "payload_json",
        "request_id",
      ]) {
        expect(cols).toContain(expected);
      }
      // Derived counters are NEVER columns (server-recomputed, never synced).
      expect(cols).not.toContain("access_count");
    } finally {
      store.close();
    }
  });

  it("v4 creates the idx_memory_emp_active index", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const indexes = store
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='memory_items' ORDER BY name",
        )
        .all()
        .map((r) => r.name);
      expect(indexes).toContain("idx_memory_emp_active");
    } finally {
      store.close();
    }
  });

  // P6 (task digests): migration v5 adds the SQLite-local two-phase digest
  // tables (`task_digest_drafts` + `digest_jobs`).
  it("creates the v5 task_digest_drafts + digest_jobs tables", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      const tables = tableNames(store);
      expect(tables).toContain("task_digest_drafts");
      expect(tables).toContain("digest_jobs");
    } finally {
      store.close();
    }
  });

  it("v5 task_digest_drafts carries the structural-draft columns", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const cols = store
        .prepare<[], { name: string }>("PRAGMA table_info(task_digest_drafts)")
        .all()
        .map((r) => r.name);
      for (const expected of [
        "task_id",
        "conversation_id",
        "trigger_type",
        "started_at",
        "ended_at",
        "outcome",
        "apps_json",
        "entities_json",
        "artifacts_json",
        "created_at",
      ]) {
        expect(cols).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  it("v5 digest_jobs carries the bounded-retry status columns", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const cols = store
        .prepare<[], { name: string }>("PRAGMA table_info(digest_jobs)")
        .all()
        .map((r) => r.name);
      for (const expected of [
        "job_id",
        "task_id",
        "status",
        "attempts",
        "last_error",
        "updated_at",
      ]) {
        expect(cols).toContain(expected);
      }
    } finally {
      store.close();
    }
  });

  it("v5 creates the digest_jobs status + task indexes", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const indexes = store
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='digest_jobs' ORDER BY name",
        )
        .all()
        .map((r) => r.name);
      expect(indexes).toContain("idx_digest_jobs_status");
      expect(indexes).toContain("idx_digest_jobs_task");
    } finally {
      store.close();
    }
  });

  it("applies v5 on a DB that already has v1..v4, then is idempotent", () => {
    const upToV4 = freshStore();
    const v1ToV4 = MIGRATIONS.filter((m) => m.version <= 4);
    expect(v1ToV4.length).toBe(4);
    try {
      upToV4.exec(
        "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
          "  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL" +
          ") WITHOUT ROWID;",
      );
      for (const m of v1ToV4) {
        upToV4.transaction((tx) => {
          tx.exec(m.sql);
          tx.prepare(
            "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
          ).run(m.version, new Date().toISOString());
        });
      }
      expect(tableNames(upToV4)).not.toContain("task_digest_drafts");

      // All migrations after v4 are pending (v5 task digests + v6 entity
      // graph). Use the count so adding a later migration does not break this.
      const applied = runMigrations(upToV4);
      expect(applied.isOk() && applied.value.applied).toBe(
        MIGRATIONS.length - 4,
      );
      expect(tableNames(upToV4)).toContain("task_digest_drafts");
      expect(tableNames(upToV4)).toContain("digest_jobs");

      const rerun = runMigrations(upToV4);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      upToV4.close();
    }
  });

  it("applies v4 on a DB that already has v1+v2+v3, then is idempotent", () => {
    const upToV3 = freshStore();
    const v1v2v3 = MIGRATIONS.filter((m) => m.version <= 3);
    expect(v1v2v3.length).toBe(3);
    try {
      upToV3.exec(
        "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
          "  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL" +
          ") WITHOUT ROWID;",
      );
      for (const m of v1v2v3) {
        upToV3.transaction((tx) => {
          tx.exec(m.sql);
          tx.prepare(
            "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
          ).run(m.version, new Date().toISOString());
        });
      }
      expect(tableNames(upToV3)).not.toContain("memory_items");

      // All migrations after v3 are pending (v4 memory mirror + v5 task
      // digests). Use the count so adding a later migration does not break this.
      const applied = runMigrations(upToV3);
      expect(applied.isOk() && applied.value.applied).toBe(
        MIGRATIONS.length - 3,
      );
      expect(tableNames(upToV3)).toContain("memory_items");
      expect(tableNames(upToV3)).toContain("memory_fts");

      const rerun = runMigrations(upToV3);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      upToV3.close();
    }
  });
});

describe("toStorageHarnessError (mapping table)", () => {
  function syntheticSqliteError(code: string, message: string): unknown {
    const e: { code: string; message: string; name: string } = Object.assign(
      new Error(message),
      { code, name: "SqliteError" as const },
    );
    return e;
  }

  it("maps SQLITE_CORRUPT to programmer_error", () => {
    const harness = toStorageHarnessError(
      syntheticSqliteError("SQLITE_CORRUPT", "db is corrupt"),
      { op: "test" },
    );
    expect(harness.kind).toBe("programmer_error");
  });

  it.each([
    ["SQLITE_BUSY", "timeout"],
    ["SQLITE_FULL", "external"],
    ["SQLITE_IOERR", "external"],
    ["SQLITE_READONLY", "permission_denied"],
  ] as const)("maps %s to tool_error.%s", (sqliteCode, expectedCode) => {
    const harness = toStorageHarnessError(
      syntheticSqliteError(sqliteCode, `${sqliteCode} happened`),
      { op: "test" },
    );
    expect(harness.kind).toBe("tool_error");
    if (harness.kind === "tool_error") {
      expect(harness.toolName).toBe("sqlite");
      expect(harness.code).toBe(expectedCode);
    }
  });

  it("maps SQLITE_CONSTRAINT on (agent_run_events, seq) to validation_error[seq]", () => {
    const harness = toStorageHarnessError(
      syntheticSqliteError(
        "SQLITE_CONSTRAINT",
        "UNIQUE constraint failed: agent_run_events.agent_run_id, agent_run_events.seq",
      ),
      { op: "append" },
    );
    expect(harness.kind).toBe("validation_error");
    if (harness.kind === "validation_error") {
      expect(harness.path).toEqual(["seq"]);
    }
  });

  it("maps other SQLITE_CONSTRAINT violations to tool_error.validation", () => {
    const harness = toStorageHarnessError(
      syntheticSqliteError(
        "SQLITE_CONSTRAINT",
        "FOREIGN KEY constraint failed",
      ),
      { op: "insert" },
    );
    expect(harness.kind).toBe("tool_error");
    if (harness.kind === "tool_error") {
      expect(harness.code).toBe("validation");
    }
  });

  it("falls through to toHarnessError for non-SqliteError values", () => {
    const harness = toStorageHarnessError(new Error("plain error"), {
      op: "test",
    });
    expect(harness.kind).toBe("programmer_error");
  });

  it("maps unknown SQLITE_* codes to tool_error.internal", () => {
    const harness = toStorageHarnessError(
      syntheticSqliteError("SQLITE_RANGE", "out of range"),
      { op: "test" },
    );
    expect(harness.kind).toBe("tool_error");
    if (harness.kind === "tool_error") {
      expect(harness.code).toBe("internal");
    }
  });
});
