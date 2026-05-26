// Vitest suite for the SQLite-backed `ReplaySnapshotPort` (Phase 05 Chunk 5).
// Covers save/load at exact seq, latest-load semantics, atSeq=0 → null,
// overwrite-on-conflict, last-N pruning, run isolation, and corrupt-JSON
// surfacing as `programmer_error` (R9).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRunIdSchema } from "../../../runtime/run-config.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteReplaySnapshots } from "../sqlite-replay-snapshots.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

const RUN_A = AgentRunIdSchema.parse("run_snap_a");
const RUN_B = AgentRunIdSchema.parse("run_snap_b");

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-snap-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(migrated.error)}`);
  }
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("createSqliteReplaySnapshots - save / load round-trip", () => {
  it("save then load returns the same seq and snapshot", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    const saveR = await snap.save({
      agentRunId: RUN_A,
      seq: 1,
      snapshot: { a: 1 },
    });
    expect(saveR.isOk()).toBe(true);

    const loadR = await snap.load({ agentRunId: RUN_A });
    expect(loadR.isOk()).toBe(true);
    if (loadR.isOk() && loadR.value !== null) {
      expect(loadR.value.seq).toBe(1);
      expect(loadR.value.snapshot).toEqual({ a: 1 });
    } else {
      throw new Error("expected non-null load");
    }
  });

  it("load on an empty run returns ok(null)", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    const r = await snap.load({ agentRunId: RUN_A });
    expect(r.isOk()).toBe(true);
    if (r.isOk()) expect(r.value).toBeNull();
  });
});

describe("createSqliteReplaySnapshots - atSeq selection", () => {
  it("load({atSeq: N}) returns the snapshot at the largest seq <= N; load({}) returns the latest", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    await snap.save({ agentRunId: RUN_A, seq: 1, snapshot: { v: 1 } });
    await snap.save({ agentRunId: RUN_A, seq: 2, snapshot: { v: 2 } });
    await snap.save({ agentRunId: RUN_A, seq: 3, snapshot: { v: 3 } });

    const at2 = await snap.load({ agentRunId: RUN_A, atSeq: 2 });
    expect(at2.isOk()).toBe(true);
    if (at2.isOk() && at2.value !== null) {
      expect(at2.value.seq).toBe(2);
      expect(at2.value.snapshot).toEqual({ v: 2 });
    } else {
      throw new Error("expected at2 result");
    }

    const latest = await snap.load({ agentRunId: RUN_A });
    expect(latest.isOk()).toBe(true);
    if (latest.isOk() && latest.value !== null) {
      expect(latest.value.seq).toBe(3);
    } else {
      throw new Error("expected latest result");
    }
  });

  it("load({atSeq: 0}) when nothing <= 0 exists returns ok(null)", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    await snap.save({ agentRunId: RUN_A, seq: 1, snapshot: {} });
    const r = await snap.load({ agentRunId: RUN_A, atSeq: 0 });
    expect(r.isOk()).toBe(true);
    if (r.isOk()) expect(r.value).toBeNull();
  });
});

describe("createSqliteReplaySnapshots - overwrite", () => {
  it("saving the same (agentRunId, seq) twice overwrites the payload", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    await snap.save({ agentRunId: RUN_A, seq: 5, snapshot: { first: true } });
    await snap.save({ agentRunId: RUN_A, seq: 5, snapshot: { second: true } });

    const r = await snap.load({ agentRunId: RUN_A, atSeq: 5 });
    expect(r.isOk()).toBe(true);
    if (r.isOk() && r.value !== null) {
      expect(r.value.snapshot).toEqual({ second: true });
    } else {
      throw new Error("expected overwritten payload");
    }
  });
});

describe("createSqliteReplaySnapshots - pruning", () => {
  it("keepPerRun=3 leaves only the top-3 seqs after saving 5", async () => {
    const snap = createSqliteReplaySnapshots({ store, keepPerRun: 3 });
    for (let seq = 1; seq <= 5; seq += 1) {
      await snap.save({ agentRunId: RUN_A, seq, snapshot: { seq } });
    }

    const remaining = store
      .prepare<[string], { seq: number }>(
        "SELECT seq FROM replay_snapshots WHERE agent_run_id = ? ORDER BY seq ASC",
      )
      .all(RUN_A);
    expect(remaining.map((r) => r.seq)).toEqual([3, 4, 5]);
  });

  it("two runs are isolated; pruning one does not touch the other", async () => {
    const snap = createSqliteReplaySnapshots({ store, keepPerRun: 2 });
    // Run A: 3 saves → keep top 2 (seq 2, 3).
    await snap.save({ agentRunId: RUN_A, seq: 1, snapshot: { a: 1 } });
    await snap.save({ agentRunId: RUN_A, seq: 2, snapshot: { a: 2 } });
    await snap.save({ agentRunId: RUN_A, seq: 3, snapshot: { a: 3 } });
    // Run B: 1 save → must NOT be pruned to zero.
    await snap.save({ agentRunId: RUN_B, seq: 1, snapshot: { b: 1 } });

    const runA = store
      .prepare<[string], { seq: number }>(
        "SELECT seq FROM replay_snapshots WHERE agent_run_id = ? ORDER BY seq ASC",
      )
      .all(RUN_A);
    const runB = store
      .prepare<[string], { seq: number }>(
        "SELECT seq FROM replay_snapshots WHERE agent_run_id = ? ORDER BY seq ASC",
      )
      .all(RUN_B);
    expect(runA.map((r) => r.seq)).toEqual([2, 3]);
    expect(runB.map((r) => r.seq)).toEqual([1]);
  });
});

describe("createSqliteReplaySnapshots - corrupt JSON surfaces programmer_error", () => {
  it("load on a row whose snapshot_json was hand-edited to invalid JSON returns programmer_error", async () => {
    const snap = createSqliteReplaySnapshots({ store });
    await snap.save({ agentRunId: RUN_A, seq: 7, snapshot: { ok: true } });
    // Hand-edit the JSON column to invalid JSON to simulate corruption.
    store
      .prepare<[string, string, number], unknown>(
        "UPDATE replay_snapshots SET snapshot_json = ? " +
          "WHERE agent_run_id = ? AND seq = ?",
      )
      .run("{not valid json", RUN_A, 7);

    const r = await snap.load({ agentRunId: RUN_A, atSeq: 7 });
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("programmer_error");
      if (r.error.kind === "programmer_error") {
        expect(r.error.message).toContain("corrupt snapshot");
      }
    }
  });
});
