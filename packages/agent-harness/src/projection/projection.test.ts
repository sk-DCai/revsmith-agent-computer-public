// Tests: projection queue schema + in-memory FIFO behavior.

import { err, ok } from "neverthrow";
import { describe, expect, it } from "vitest";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import {
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
  createInMemoryProjectionQueue,
} from "./projection-queue.js";

const RUN_ID = AgentRunIdSchema.parse("run_proj_1");
const FIXED_DATE = "2026-05-25T00:00:00.000Z";

function makeItem(id: string, kind = "message_timeline" as const): ProjectionQueueItem {
  return {
    itemId: id,
    itemKind: kind,
    agentRunId: RUN_ID,
    seq: Number(id.charCodeAt(0)),
    payload: { id },
    enqueuedAt: FIXED_DATE,
  };
}

describe("ProjectionQueueItemSchema", () => {
  it("accepts a valid item", () => {
    const parsed = ProjectionQueueItemSchema.safeParse(makeItem("i1"));
    expect(parsed.success).toBe(true);
  });

  it("rejects unknown itemKind", () => {
    const parsed = ProjectionQueueItemSchema.safeParse({
      ...makeItem("i1"),
      itemKind: "unknown_kind",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects empty itemId", () => {
    const parsed = ProjectionQueueItemSchema.safeParse({
      ...makeItem(""),
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects missing seq", () => {
    const parsed = ProjectionQueueItemSchema.safeParse({
      ...makeItem("a"),
      seq: undefined,
    });
    expect(parsed.success).toBe(false);
  });
});

describe("createInMemoryProjectionQueue", () => {
  it("enqueue + flush happy path removes items", async () => {
    const q = createInMemoryProjectionQueue();
    await q.enqueue(makeItem("a"));
    await q.enqueue(makeItem("b"));
    const seen: string[] = [];
    const flushed = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(flushed.isOk()).toBe(true);
    if (flushed.isOk()) {
      expect(flushed.value.flushed).toBe(2);
      expect(flushed.value.failed).toBe(0);
    }
    expect(seen).toEqual(["a", "b"]);

    // queue is empty now
    const next = await q.flush(async () => ok(undefined));
    if (next.isOk()) expect(next.value.flushed).toBe(0);
  });

  it("respects maxBatch and leaves leftover for next flush", async () => {
    const q = createInMemoryProjectionQueue();
    for (const id of ["a", "b", "c", "d"]) {
      await q.enqueue(makeItem(id));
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
    expect(seen1).toEqual(["a", "b"]);

    const seen2: string[] = [];
    const second = await q.flush(async (items) => {
      for (const it of items) seen2.push(it.itemId);
      return ok(undefined);
    });
    expect(second.isOk()).toBe(true);
    if (second.isOk()) expect(second.value.flushed).toBe(2);
    expect(seen2).toEqual(["c", "d"]);
  });

  it("retains items in queue when handler returns err", async () => {
    const q = createInMemoryProjectionQueue();
    await q.enqueue(makeItem("a"));
    await q.enqueue(makeItem("b"));
    const first = await q.flush(async () =>
      err({
        kind: "tool_error",
        toolName: "projection_writer",
        code: "external",
        message: "convex down",
      }),
    );
    expect(first.isOk()).toBe(true);
    if (first.isOk()) {
      expect(first.value.flushed).toBe(0);
      expect(first.value.failed).toBe(2);
    }
    // retry succeeds because items are still present.
    const seen: string[] = [];
    const second = await q.flush(async (items) => {
      for (const it of items) seen.push(it.itemId);
      return ok(undefined);
    });
    expect(second.isOk()).toBe(true);
    if (second.isOk()) expect(second.value.flushed).toBe(2);
    expect(seen).toEqual(["a", "b"]);
  });

  it("supports interleaved enqueue + flush", async () => {
    const q = createInMemoryProjectionQueue();
    await q.enqueue(makeItem("a"));
    const seen1: string[] = [];
    await q.flush(async (items) => {
      for (const it of items) seen1.push(it.itemId);
      return ok(undefined);
    });
    await q.enqueue(makeItem("b"));
    const seen2: string[] = [];
    await q.flush(async (items) => {
      for (const it of items) seen2.push(it.itemId);
      return ok(undefined);
    });
    expect(seen1).toEqual(["a"]);
    expect(seen2).toEqual(["b"]);
  });

  it("dedupes queued items by agentRunId, seq, and kind", async () => {
    const q = createInMemoryProjectionQueue();
    await q.enqueue(makeItem("a"));
    await q.enqueue({ ...makeItem("duplicate"), itemId: "duplicate", seq: 97 });
    const seen: string[] = [];
    await q.flush(async (items) => {
      for (const item of items) seen.push(item.itemId);
      return ok(undefined);
    });
    expect(seen).toEqual(["a"]);
  });

  it("rejects invalid enqueue payloads with validation_error", async () => {
    const q = createInMemoryProjectionQueue();
    const bogus = {
      itemId: "",
      itemKind: "message_timeline",
      agentRunId: RUN_ID,
      seq: 1,
      payload: {},
      enqueuedAt: FIXED_DATE,
    } as unknown as ProjectionQueueItem;
    const r = await q.enqueue(bogus);
    expect(r.isErr()).toBe(true);
    if (r.isErr()) expect(r.error.kind).toBe("validation_error");
  });
});
