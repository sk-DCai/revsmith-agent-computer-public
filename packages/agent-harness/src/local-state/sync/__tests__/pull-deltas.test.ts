// Vitest suite for the reusable pull-and-apply mechanism (P3). Exercises the
// pull → validate → applyDelta → advance-cursor loop against a real SQLite sync
// store and a fake `DeltaSource`. Proves: a cloud-origin delta lands and
// renders (Mode 3 money path, at the harness level), the cursor advances and
// re-pull is idempotent, and a malformed row is skipped (not applied) without
// stalling the good rows.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../sqlite/sqlite-store.js";
import { syncCursorScopeKey } from "../local-sync-store.js";
import { type DeltaPage, type DeltaSource, pullMutableFamily } from "../pull-deltas.js";
import { createSqliteSyncStore } from "../sqlite/sqlite-sync-store.js";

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-pull-"));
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

function taskDeltaDto(rev: number, overrides: Record<string, unknown> = {}) {
  return {
    family: "task",
    taskId: `task_${rev}`,
    conversationId: "conv_1",
    orgId: "org_1",
    status: "running_active",
    title: `t${rev}`,
    description: null,
    rev,
    deletedAt: null,
    updatedAt: 1_700_000_000_000 + rev,
    requestId: null,
    payload: { status: "running_active", title: `t${rev}` },
    ...overrides,
  };
}

/** A scripted source returning fixed pages keyed by `sinceRev`. */
function scriptedSource(pages: Record<number, DeltaPage>): DeltaSource {
  return async ({ sinceRev }) =>
    pages[sinceRev] ?? { rows: [], nextRev: null };
}

describe("pullMutableFamily", () => {
  it("hydrates from cursor=none: pulls cloud-origin tasks and they render (Mode 3)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const source = scriptedSource({
      // First pull (no cursor → sinceRev -1) returns two cloud-origin tasks.
      [-1]: {
        rows: [taskDeltaDto(0), taskDeltaDto(1)],
        nextRev: 1,
      },
    });

    const res = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source,
      store: sut,
    });
    expect(res.isOk()).toBe(true);
    if (res.isOk()) {
      expect(res.value.applied).toBe(2);
      expect(res.value.skipped).toBe(0);
      expect(res.value.cursorRev).toBe(1);
    }

    // The cloud-origin rows are now local and render via listByScope.
    const live = await sut.listByScope("task", "conv_1");
    expect(live.isOk() && live.value.length).toBe(2);

    // The cursor advanced.
    const cursor = await sut.getCursor(syncCursorScopeKey("task", "conv_1"));
    expect(cursor.isOk() && cursor.value?.lastRev).toBe(1);
  });

  it("advances the cursor and re-pull is idempotent", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    let pullCount = 0;
    const source: DeltaSource = async ({ sinceRev }) => {
      pullCount += 1;
      if (sinceRev < 0) return { rows: [taskDeltaDto(0)], nextRev: 0 };
      // Once the cursor is at 0, the server has nothing newer.
      return { rows: [], nextRev: null };
    };

    const first = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source,
      store: sut,
    });
    expect(first.isOk() && first.value.applied).toBe(1);

    const second = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source,
      store: sut,
    });
    // Nothing new applied on the second pull; cursor unchanged.
    expect(second.isOk() && second.value.applied).toBe(0);
    expect(second.isOk() && second.value.cursorRev).toBe(0);
    expect(pullCount).toBe(2);

    const live = await sut.listByScope("task", "conv_1");
    expect(live.isOk() && live.value.length).toBe(1);
  });

  it("skips a malformed row without stalling the good rows", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const source = scriptedSource({
      [-1]: {
        rows: [
          taskDeltaDto(0),
          // Malformed: rev is negative (fails DTO validation).
          taskDeltaDto(1, { rev: -5 }),
          taskDeltaDto(2),
        ],
        nextRev: 2,
      },
    });
    const res = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source,
      store: sut,
    });
    expect(res.isOk()).toBe(true);
    if (res.isOk()) {
      expect(res.value.applied).toBe(2);
      expect(res.value.skipped).toBe(1);
    }
    const live = await sut.listByScope("task", "conv_1");
    expect(live.isOk() && live.value.length).toBe(2);
  });

  it("applies a tombstone pulled for an existing local row (delete propagates)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    // Seed a live row via a first pull.
    await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source: scriptedSource({
        [-1]: { rows: [taskDeltaDto(0, { taskId: "task_x" })], nextRev: 0 },
      }),
      store: sut,
    });
    expect((await sut.listByScope("task", "conv_1")).isOk()).toBe(true);

    // A later pull carries a tombstone with a higher rev.
    const res = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source: scriptedSource({
        [0]: {
          rows: [
            taskDeltaDto(1, {
              taskId: "task_x",
              deletedAt: 1_700_000_500_000,
            }),
          ],
          nextRev: 1,
        },
      }),
      store: sut,
    });
    expect(res.isOk() && res.value.applied).toBe(1);
    const live = await sut.listByScope("task", "conv_1");
    expect(live.isOk() && live.value.length).toBe(0);
  });

  it("surfaces a delta-source failure as a Result error (does not throw)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const source: DeltaSource = async () => {
      throw new Error("network down");
    };
    const res = await pullMutableFamily({
      family: "task",
      scopeId: "conv_1",
      source,
      store: sut,
    });
    expect(res.isErr()).toBe(true);
  });
});
