// Vitest suite for the SQLite-backed `ProjectionQueuePort` (Phase 05 Chunk 6).
// Mirrors the in-memory queue's contract:
// - FIFO order across runs (ORDER BY agent_run_id, seq, enqueued_at)
// - Idempotency-key dedup via the UNIQUE index on `idempotency_key`
// - Handler-err keeps items enqueued; handler-ok deletes only the flushed batch
// - Crash-mid-handler (close before DELETE) preserves items on reopen
// - Corrupt rows fail the batch; bad maxBatch returns validation_error

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
} from "../../../projection/projection-queue.js";
import { AgentRunIdSchema } from "../../../runtime/run-config.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteProjectionQueue } from "../sqlite-projection-queue.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

const RUN_A = AgentRunIdSchema.parse("run_proj_a");
const RUN_B = AgentRunIdSchema.parse("run_proj_b");
const FIXED_DATE = "2026-05-25T00:00:00.000Z";

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-projq-"));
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

function makeItem(
  itemId: string,
  seq: number,
  runId = RUN_A,
  kind: ProjectionQueueItem["itemKind"] = "message_timeline",
  enqueuedAt: string = FIXED_DATE,
): ProjectionQueueItem {
  return ProjectionQueueItemSchema.parse({
    itemId,
    itemKind: kind,
    agentRunId: runId,
    seq,
    payload: { id: itemId },
    enqueuedAt,
  });
}

interface QueueCountRow {
  readonly c: number;
}

function rowCount(): number {
  const row = store
    .prepare<[], QueueCountRow>(
      "SELECT COUNT(*) AS c FROM projection_queue",
    )
    .get();
  return row?.c ?? 0;
}

describe("createSqliteProjectionQueue - enqueue + flush", () => {
  it("flush yields parsed items in FIFO order and returns flushed=N, failed=0", async () => {
    const q = createSqliteProjectionQueue({ store });
    await q.enqueue(makeItem("a", 1));
    await q.enqueue(makeItem("b", 2));
    await q.enqueue(makeItem("c", 3));

    const seen: string[] = [];
    const result = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.flushed).toBe(3);
      expect(result.value.failed).toBe(0);
    }
    expect(seen).toEqual(["a", "b", "c"]);
    expect(rowCount()).toBe(0);
  });

  it("empty queue returns ok({ flushed: 0, failed: 0 })", async () => {
    const q = createSqliteProjectionQueue({ store });
    const result = await q.flush(async () => ok(undefined));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({ flushed: 0, failed: 0 });
    }
  });
});

describe("createSqliteProjectionQueue - idempotency", () => {
  it("duplicate idempotency-key (different item_ids) is a no-op second enqueue", async () => {
    const q = createSqliteProjectionQueue({ store });
    // Both items derive the SAME key: `RUN_A:1:message_timeline`.
    const first = await q.enqueue(makeItem("first-id", 1));
    expect(first.isOk()).toBe(true);
    const second = await q.enqueue(makeItem("second-id", 1));
    expect(second.isOk()).toBe(true);
    // Exactly one row should be queued.
    expect(rowCount()).toBe(1);
    // The retained row is the FIRST insert.
    const row = store
      .prepare<[], { item_id: string }>(
        "SELECT item_id FROM projection_queue",
      )
      .get();
    expect(row?.item_id).toBe("first-id");
  });

  it("explicit idempotencyKey is honored on dedup", async () => {
    const q = createSqliteProjectionQueue({ store });
    const a = await q.enqueue({
      ...makeItem("id-a", 1),
      idempotencyKey: "shared-key",
    });
    expect(a.isOk()).toBe(true);
    const b = await q.enqueue({
      ...makeItem("id-b", 2),
      idempotencyKey: "shared-key",
    });
    expect(b.isOk()).toBe(true);
    expect(rowCount()).toBe(1);
  });

  it("duplicate item_id (different idempotency-key) returns validation_error[itemId]", async () => {
    const q = createSqliteProjectionQueue({ store });
    const a = await q.enqueue(makeItem("collide", 1));
    expect(a.isOk()).toBe(true);
    // Same item_id but different (seq) so idempotency_key differs -> we hit
    // PRIMARY KEY on item_id rather than UNIQUE on idempotency_key.
    const b = await q.enqueue(makeItem("collide", 2));
    expect(b.isErr()).toBe(true);
    if (b.isErr()) {
      expect(b.error.kind).toBe("validation_error");
      if (b.error.kind === "validation_error") {
        expect(b.error.path).toEqual(["itemId"]);
      }
    }
  });
});

describe("createSqliteProjectionQueue - handler error semantics", () => {
  it("handler err leaves items enqueued; failed reports batch size", async () => {
    const q = createSqliteProjectionQueue({ store });
    await q.enqueue(makeItem("a", 1));
    await q.enqueue(makeItem("b", 2));

    const result = await q.flush(async () =>
      err({
        kind: "tool_error",
        toolName: "projection_writer",
        code: "external",
        message: "convex down",
      }),
    );
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.flushed).toBe(0);
      expect(result.value.failed).toBe(2);
    }
    // Items remain enqueued.
    expect(rowCount()).toBe(2);

    // A subsequent flush with a successful handler drains them.
    const seen: string[] = [];
    const retry = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(retry.isOk()).toBe(true);
    if (retry.isOk()) expect(retry.value.flushed).toBe(2);
    expect(seen).toEqual(["a", "b"]);
    expect(rowCount()).toBe(0);
  });
});

describe("createSqliteProjectionQueue - FIFO across runs", () => {
  it("orders rows by (agent_run_id ASC, seq ASC, enqueued_at ASC)", async () => {
    const q = createSqliteProjectionQueue({ store });
    // Interleave runs; assert ORDER BY puts RUN_A rows first, then RUN_B,
    // both by ascending seq.
    await q.enqueue(makeItem("a3", 3, RUN_A));
    await q.enqueue(makeItem("b1", 1, RUN_B));
    await q.enqueue(makeItem("a1", 1, RUN_A));
    await q.enqueue(makeItem("b2", 2, RUN_B));
    await q.enqueue(makeItem("a2", 2, RUN_A));

    const seen: string[] = [];
    await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(seen).toEqual(["a1", "a2", "a3", "b1", "b2"]);
  });

  it("maxBatch respects FIFO and leaves leftover", async () => {
    const q = createSqliteProjectionQueue({ store });
    for (let i = 1; i <= 5; i += 1) {
      await q.enqueue(makeItem(`i${i}`, i));
    }
    const seen1: string[] = [];
    const first = await q.flush(
      async (items) => {
        for (const it of items) seen1.push(it.itemId);
        return ok(undefined);
      },
      { maxBatch: 2 },
    );
    expect(first.isOk()).toBe(true);
    if (first.isOk()) expect(first.value.flushed).toBe(2);
    expect(seen1).toEqual(["i1", "i2"]);
    expect(rowCount()).toBe(3);

    const seen2: string[] = [];
    const second = await q.flush(async (items) => {
      for (const it of items) seen2.push(it.itemId);
      return ok(undefined);
    });
    expect(second.isOk()).toBe(true);
    expect(seen2).toEqual(["i3", "i4", "i5"]);
    expect(rowCount()).toBe(0);
  });
});

describe("createSqliteProjectionQueue - validation guards", () => {
  it("maxBatch <= 0 returns validation_error[maxBatch]", async () => {
    const q = createSqliteProjectionQueue({ store });
    const result = await q.flush(async () => ok(undefined), { maxBatch: 0 });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
      if (result.error.kind === "validation_error") {
        expect(result.error.path).toEqual(["maxBatch"]);
      }
    }
  });

  it("rejects an invalid item payload with validation_error", async () => {
    const q = createSqliteProjectionQueue({ store });
    const bogus = {
      itemId: "",
      itemKind: "message_timeline",
      agentRunId: RUN_A,
      seq: 1,
      payload: {},
      enqueuedAt: FIXED_DATE,
    } as unknown as ProjectionQueueItem;
    const result = await q.enqueue(bogus);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.kind).toBe("validation_error");
  });
});

describe("createSqliteProjectionQueue - crash safety", () => {
  it("items survive a close mid-handler-ack (re-flush on reopen)", async () => {
    const qBefore = createSqliteProjectionQueue({ store });
    await qBefore.enqueue(makeItem("a", 1));
    await qBefore.enqueue(makeItem("b", 2));

    // Simulate a "select rows -> hand to handler -> CRASH" scenario by reading
    // rows ourselves and then closing the store WITHOUT calling DELETE. This
    // is equivalent to the process dying between handler ack and our delete tx.
    const rows = store
      .prepare<[], { item_id: string }>(
        "SELECT item_id FROM projection_queue",
      )
      .all();
    expect(rows.map((r) => r.item_id).sort()).toEqual(["a", "b"]);

    store.close();

    // Re-open against the same directory and assert rows survived.
    const reopened = createSqliteStore({ dir: tmpDir });
    store = reopened; // so afterEach cleans up the new handle
    const migrated = runMigrations(reopened);
    expect(migrated.isOk()).toBe(true);

    const qAfter = createSqliteProjectionQueue({ store: reopened });
    const seen: string[] = [];
    const result = await qAfter.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) expect(result.value.flushed).toBe(2);
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("createSqliteProjectionQueue - corrupt rows", () => {
  it("fails the batch when a selected row has non-JSON payload", async () => {
    const q = createSqliteProjectionQueue({ store });
    await q.enqueue(makeItem("good-1", 1));

    // Inject a corrupt row via raw SQL.
    store
      .prepare<
        [string, string, string, number, string, string, string],
        unknown
      >(
        "INSERT INTO projection_queue " +
          "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "corrupt",
        "message_timeline",
        RUN_A,
        2,
        `${RUN_A}:2:message_timeline`,
        "not-json",
        FIXED_DATE,
      );
    await q.enqueue(makeItem("good-3", 3));

    const seen: string[] = [];
    const result = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        kind: "programmer_error",
        message: expect.stringContaining("corrupt projection_queue payload"),
      });
    }
    expect(seen).toEqual([]);
    // Nothing is deleted: callers need a repair/audit path rather than silent
    // ordered replay drift.
    const remaining = store
      .prepare<[], { item_id: string }>(
        "SELECT item_id FROM projection_queue ORDER BY seq",
      )
      .all();
    expect(remaining.map((r) => r.item_id)).toEqual([
      "good-1",
      "corrupt",
      "good-3",
    ]);
  });

  it("fails the batch when a row envelope fails ProjectionQueueItemSchema", async () => {
    const q = createSqliteProjectionQueue({ store });
    await q.enqueue(makeItem("good-1", 1));

    // Insert a row with structurally-valid JSON but an unknown itemKind.
    store
      .prepare<
        [string, string, string, number, string, string, string],
        unknown
      >(
        "INSERT INTO projection_queue " +
          "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "bad-kind",
        "not_a_known_kind",
        RUN_A,
        2,
        `${RUN_A}:2:not_a_known_kind`,
        JSON.stringify({ id: "bad" }),
        FIXED_DATE,
      );

    const seen: string[] = [];
    const result = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error).toMatchObject({
        kind: "validation_error",
        message: expect.stringContaining("corrupt projection_queue row"),
      });
    }
    expect(seen).toEqual([]);
  });
});
