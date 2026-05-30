// Vitest suite for the SQLite-backed `LocalSyncStore` (P3 — mutable-entity
// delta sync). Runs against a real SQLite file under os.tmpdir() per DP-05-h.
// Mirrors the sqlite-message-store.test.ts structure.
//
// Covers the apply rule (contract §5): higher-rev overwrites, lower/equal-rev
// ignored (idempotent re-apply), tombstone deletes, a local UNSYNCED edit
// survives a stale pull, echo adoption keeps the local payload, and the cursor
// advances / is idempotent.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../../sqlite/sqlite-store.js";
import type { ApplyDeltaRow } from "../../local-sync-store.js";
import { createSqliteSyncStore } from "../sqlite-sync-store.js";

let tmpDir: string;
let store: SqliteStore;
let seq = 0;

function nowFactory(): () => string {
  return () => {
    seq += 1;
    return `2026-05-30T00:00:${String(seq).padStart(2, "0")}.000Z`;
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-sync-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(migrated.error)}`);
  }
  seq = 0;
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function taskDelta(overrides: Partial<ApplyDeltaRow> = {}): ApplyDeltaRow {
  return {
    family: "task",
    entityId: "task_1",
    scopeKey: "conv_1",
    orgId: "org_1",
    rev: 1,
    deletedAt: null,
    requestId: null,
    payload: { status: "running_active", title: "Investigate flake" },
    ...overrides,
  };
}

describe("createSqliteSyncStore — apply rule", () => {
  it("inserts a row that does not exist locally (cloud-origin pull)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("task", [taskDelta({ rev: 1 })]);
    expect(res.isOk()).toBe(true);
    if (res.isOk()) expect(res.value.outcomes).toEqual(["inserted"]);

    const got = await sut.getRow("task", "task_1");
    expect(got.isOk() && got.value?.rev).toBe(1);
    if (got.isOk() && got.value) {
      expect(got.value.payload).toEqual({
        status: "running_active",
        title: "Investigate flake",
      });
    }
  });

  it("higher rev overwrites the local row", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("task", [
      taskDelta({ rev: 1, payload: { status: "running_active", title: "v1" } }),
    ]);
    const res = await sut.applyDelta("task", [
      taskDelta({ rev: 2, payload: { status: "completed", title: "v2" } }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["updated"]);
    const got = await sut.getRow("task", "task_1");
    if (got.isOk() && got.value) {
      expect(got.value.rev).toBe(2);
      expect(got.value.payload).toEqual({ status: "completed", title: "v2" });
    }
  });

  it("lower OR equal rev is ignored (idempotent re-apply / stale)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("task", [
      taskDelta({ rev: 5, payload: { status: "completed", title: "current" } }),
    ]);
    // lower rev
    const lower = await sut.applyDelta("task", [
      taskDelta({ rev: 3, payload: { status: "running_active", title: "old" } }),
    ]);
    expect(lower.isOk() && lower.value.outcomes).toEqual(["ignored_stale"]);
    // equal rev (idempotent re-apply of the same delta)
    const equal = await sut.applyDelta("task", [
      taskDelta({ rev: 5, payload: { status: "completed", title: "current" } }),
    ]);
    expect(equal.isOk() && equal.value.outcomes).toEqual(["ignored_stale"]);

    const got = await sut.getRow("task", "task_1");
    if (got.isOk() && got.value) {
      expect(got.value.rev).toBe(5);
      expect(got.value.payload).toEqual({
        status: "completed",
        title: "current",
      });
    }
  });

  it("tombstone with a winning rev deletes the local row", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("task", [taskDelta({ rev: 1 })]);
    const res = await sut.applyDelta("task", [
      taskDelta({ rev: 2, deletedAt: 1_700_000_000_000 }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["deleted"]);
    const got = await sut.getRow("task", "task_1");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("a tombstone for a stale (lower) rev does NOT delete", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("task", [taskDelta({ rev: 5 })]);
    const res = await sut.applyDelta("task", [
      taskDelta({ rev: 2, deletedAt: 1_700_000_000_000 }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["ignored_stale"]);
    const got = await sut.getRow("task", "task_1");
    expect(got.isOk() && got.value?.rev).toBe(5);
  });

  it("a tombstone for a row we never had is a no-op (no ghost insert)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("task", [
      taskDelta({ rev: 9, deletedAt: 1_700_000_000_000 }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["ignored_stale"]);
    const got = await sut.getRow("task", "task_1");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("a local UNSYNCED edit survives a stale pull (different request_id)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    // Local offline edit — no server rev yet.
    await sut.upsertLocal({
      family: "task",
      entityId: "task_local",
      scopeKey: "conv_1",
      orgId: "org_1",
      requestId: "ui:local-edit",
      payload: { status: "running_active", title: "my local edit" },
    });
    // A pull arrives carrying an UNRELATED change for the same id (e.g. an older
    // server snapshot). It must NOT clobber the unsynced local work.
    const res = await sut.applyDelta("task", [
      taskDelta({
        entityId: "task_local",
        rev: 4,
        requestId: "ui:something-else",
        payload: { status: "completed", title: "server version" },
      }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["ignored_unsynced_local"]);

    const got = await sut.getRow("task", "task_local");
    if (got.isOk() && got.value) {
      expect(got.value.rev).toBeNull();
      expect(got.value.payload).toEqual({
        status: "running_active",
        title: "my local edit",
      });
    }
  });

  it("echo: the local row's own row coming back (same request_id) adopts the server rev WITHOUT rewriting payload", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.upsertLocal({
      family: "task",
      entityId: "task_echo",
      scopeKey: "conv_1",
      orgId: "org_1",
      requestId: "ui:echo-1",
      payload: { status: "running_active", title: "local canonical" },
    });
    // The same row pulls back with a server rev (the payload as the server
    // re-serialized it — may differ slightly; we keep the LOCAL payload).
    const res = await sut.applyDelta("task", [
      taskDelta({
        entityId: "task_echo",
        rev: 7,
        requestId: "ui:echo-1",
        payload: { status: "running_active", title: "server reserialized" },
      }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["adopted_echo"]);

    const got = await sut.getRow("task", "task_echo");
    if (got.isOk() && got.value) {
      // Server rev adopted...
      expect(got.value.rev).toBe(7);
      // ...but the local payload is preserved (NOT rewritten).
      expect(got.value.payload).toEqual({
        status: "running_active",
        title: "local canonical",
      });
    }
  });

  it("after echo adoption, a later higher-rev pull DOES overwrite (now that the row is synced)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.upsertLocal({
      family: "task",
      entityId: "task_x",
      scopeKey: "conv_1",
      orgId: "org_1",
      requestId: "ui:x",
      payload: { status: "running_active", title: "local" },
    });
    await sut.applyDelta("task", [
      taskDelta({ entityId: "task_x", rev: 3, requestId: "ui:x" }),
    ]);
    const res = await sut.applyDelta("task", [
      taskDelta({
        entityId: "task_x",
        rev: 4,
        requestId: "ui:x",
        payload: { status: "completed", title: "remote update" },
      }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["updated"]);
    const got = await sut.getRow("task", "task_x");
    if (got.isOk() && got.value) {
      expect(got.value.rev).toBe(4);
      expect(got.value.payload).toEqual({
        status: "completed",
        title: "remote update",
      });
    }
  });

  it("rejects a family mismatch in the batch", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("task", [
      { ...taskDelta(), family: "approval" },
    ]);
    expect(res.isErr()).toBe(true);
  });

  it("applies a batch of multiple rows in one transaction", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("task", [
      taskDelta({ entityId: "t1", rev: 1 }),
      taskDelta({ entityId: "t2", rev: 1 }),
      taskDelta({ entityId: "t3", rev: 1, deletedAt: 1_700_000_000_000 }),
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual([
      "inserted",
      "inserted",
      "ignored_stale",
    ]);
    const live = await sut.listByScope("task", "conv_1");
    expect(live.isOk() && live.value.length).toBe(2);
  });
});

describe("createSqliteSyncStore — approvals + schedules families", () => {
  it("applies an approval delta (conversation-scoped, free-form status)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("approval", [
      {
        family: "approval",
        entityId: "appr_1",
        scopeKey: "conv_1",
        orgId: "org_1",
        rev: 1,
        deletedAt: null,
        requestId: null,
        payload: { status: "pending", taskId: "task_1" },
      },
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["inserted"]);
    const got = await sut.getRow("approval", "appr_1");
    expect(got.isOk() && got.value?.payload).toEqual({
      status: "pending",
      taskId: "task_1",
    });
  });

  it("applies a schedule delta (employee-scoped)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("schedule", [
      {
        family: "schedule",
        entityId: "sched_1",
        scopeKey: "emp_1",
        orgId: "org_1",
        rev: 1,
        deletedAt: null,
        requestId: null,
        payload: { isActive: true, name: "Daily digest" },
      },
    ]);
    expect(res.isOk() && res.value.outcomes).toEqual(["inserted"]);
    const live = await sut.listByScope("schedule", "emp_1");
    expect(live.isOk() && live.value.length).toBe(1);
  });
});

describe("createSqliteSyncStore — cursors", () => {
  it("getCursor returns null when none set", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const got = await sut.getCursor("task:conv_1");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("setCursor then getCursor round-trips lastRev", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "task:conv_1", lastRev: 12 });
    const got = await sut.getCursor("task:conv_1");
    if (got.isOk() && got.value) {
      expect(got.value.lastRev).toBe(12);
      expect(got.value.lastSeq).toBeNull();
    }
  });

  it("setCursor advances the high-water mark (idempotent re-set)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "task:conv_1", lastRev: 5 });
    await sut.setCursor({ scopeKey: "task:conv_1", lastRev: 9 });
    // Re-setting the same value is a no-op upsert.
    await sut.setCursor({ scopeKey: "task:conv_1", lastRev: 9 });
    const got = await sut.getCursor("task:conv_1");
    expect(got.isOk() && got.value?.lastRev).toBe(9);
  });

  it("supports a message-family cursor via lastSeq", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 42 });
    const got = await sut.getCursor("msg:conv_1");
    if (got.isOk() && got.value) {
      expect(got.value.lastSeq).toBe(42);
      expect(got.value.lastRev).toBeNull();
    }
  });
});

describe("createSqliteSyncStore — seam validation (R9)", () => {
  it("returns a programmer_error when payload_json is corrupt", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("task", [taskDelta({ entityId: "t_corrupt", rev: 1 })]);
    store
      .prepare("UPDATE sync_tasks SET payload_json = '{bad' WHERE task_id = 't_corrupt'")
      .run();
    const got = await sut.getRow("task", "t_corrupt");
    expect(got.isErr()).toBe(true);
    if (got.isErr()) expect(got.error.kind).toBe("programmer_error");
  });
});
