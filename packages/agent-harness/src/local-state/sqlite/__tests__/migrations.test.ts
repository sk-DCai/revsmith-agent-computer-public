// Vitest suite for the forward-only migration runner (Chunk 1).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toStorageHarnessError } from "../errors.js";
import {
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

  // Cutover C6 (v3 `message_cursor`): the slim survivor of the deleted
  // mutable-entity delta sync — ONLY the `sync_cursors` table the insert-only
  // message pull needs (§5). The mutable-mirror / memory / digest / graph
  // tables (v3 `sync_*`, v4 `memory_*`, v5 `task_digest_*`, v6 `graph_*`) are
  // dropped: the schema collapses to v1 + v2 + `sync_cursors`.
  it("creates the v3 sync_cursors table", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      expect(tableNames(store)).toContain("sync_cursors");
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

  // Cutover C6 end state: a FRESH DB has exactly the retained tables and NONE
  // of the dropped mirror tables. This is the load-bearing schema assertion for
  // the irreversible drop phase.
  it("a fresh DB collapses to {v1 init, v2 messages, v3 sync_cursors} — dropped mirror tables absent", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      const tables = tableNames(store);

      // KEPT: v1 init tables + v2 messages + v3 sync_cursors (+ the migrations
      // bookkeeping table). `projection_queue` is the retained outbox.
      for (const kept of [
        "_schema_migrations",
        "agent_run_events",
        "audit_purge_log",
        "messages",
        "preview_cache",
        "projection_queue",
        "projection_queue_dead",
        "replay_snapshots",
        "result_ref_bodies",
        "result_refs",
        "shell_logs",
        "sync_cursors",
      ]) {
        expect(tables).toContain(kept);
      }

      // DROPPED: every mutable-mirror / memory / digest / graph table.
      for (const dropped of [
        "sync_tasks",
        "sync_approvals",
        "sync_schedules",
        "memory_items",
        "memory_fts",
        "memory_vec",
        "task_digest_drafts",
        "digest_jobs",
        "graph_entities",
        "graph_links",
        "graph_relations",
        "graph_lookup",
      ]) {
        expect(tables).not.toContain(dropped);
      }
    } finally {
      store.close();
    }
  });

  // P5 (Projection-queue retention): migration v4 adds the dead-letter
  // quarantine table the projection-queue flush moves corrupt rows into.
  it("creates the v4 projection_queue_dead table", () => {
    const store = freshStore();
    try {
      const run = runMigrations(store);
      expect(run.isOk()).toBe(true);
      expect(tableNames(store)).toContain("projection_queue_dead");
    } finally {
      store.close();
    }
  });

  it("v4 projection_queue_dead carries quarantine metadata columns", () => {
    const store = freshStore();
    try {
      runMigrations(store);
      const cols = store
        .prepare<[], { name: string; pk: number; notnull: number }>(
          "PRAGMA table_info(projection_queue_dead)",
        )
        .all();
      const names = cols.map((c) => c.name);
      for (const expected of [
        "item_id",
        "item_kind",
        "agent_run_id",
        "seq",
        "idempotency_key",
        "payload_json",
        "enqueued_at",
        "dead_reason",
        "dead_at",
      ]) {
        expect(names).toContain(expected);
      }
      // item_id is the PK; dead metadata is NOT NULL.
      expect(cols.find((c) => c.pk === 1)?.name).toBe("item_id");
      expect(cols.find((c) => c.name === "dead_reason")?.notnull).toBe(1);
      expect(cols.find((c) => c.name === "dead_at")?.notnull).toBe(1);
      // No UNIQUE on idempotency_key (unlike the live projection_queue): a
      // re-enqueue must still be allowed and multiple dead copies must not
      // collide. The only index is the dead_at sweep index.
      const indexes = store
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='projection_queue_dead'",
        )
        .all()
        .map((r) => r.name);
      expect(indexes).toContain("idx_projection_queue_dead_at");
    } finally {
      store.close();
    }
  });

  it("applies v4 on a DB that already has v1+v2+v3, then is idempotent", () => {
    const upToV3 = freshStore();
    const v1to3 = MIGRATIONS.filter((m) => m.version <= 3);
    expect(v1to3.length).toBe(3);
    try {
      upToV3.exec(
        "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
          "  version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL" +
          ") WITHOUT ROWID;",
      );
      for (const m of v1to3) {
        upToV3.transaction((tx) => {
          tx.exec(m.sql);
          tx.prepare(
            "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
          ).run(m.version, new Date().toISOString());
        });
      }
      expect(tableNames(upToV3)).not.toContain("projection_queue_dead");

      const applied = runMigrations(upToV3);
      expect(applied.isOk() && applied.value.applied).toBe(MIGRATIONS.length - 3);
      expect(tableNames(upToV3)).toContain("projection_queue_dead");

      const rerun = runMigrations(upToV3);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      upToV3.close();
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
      expect(tableNames(upToV2)).not.toContain("sync_cursors");

      // Exactly the pending v3 (message_cursor) migration applies.
      const applied = runMigrations(upToV2);
      expect(applied.isOk() && applied.value.applied).toBe(MIGRATIONS.length - 2);
      expect(tableNames(upToV2)).toContain("sync_cursors");

      // Re-running applies zero further migrations (idempotent re-run).
      const rerun = runMigrations(upToV2);
      expect(rerun.isOk() && rerun.value.applied).toBe(0);
    } finally {
      upToV2.close();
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
