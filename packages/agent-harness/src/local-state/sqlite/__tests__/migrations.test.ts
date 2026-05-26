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
