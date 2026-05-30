// P2 recovery test — extends the crash-restart-replay invariant to the
// projection outbox drain (contract §7, LOAD-BEARING).
//
// Scenarios:
//   1. Commit-batch items enqueued but NOT flushed before a "crash" are still
//      present after reopen and drain on next startup (the side-effecting tool
//      result reaches Convex on recovery).
//   2. A failed flush (handler error) leaves every outbox row in the queue —
//      we never wipe the outbox on a failed flush.
//
// The drain is modeled with `projectionQueue.flush(handler)` directly: the P2
// startup drain in the desktop app composes the SQLite queue with the agent-core
// `flushProjectionQueue` + Convex writer, but the load-bearing invariant lives in
// the harness queue's failure semantics, which is what this test pins.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
} from "../../projection/projection-queue.js";
import { commitBatchIdempotencyKey } from "../../projection/commit-boundary.js";
import { AgentRunIdSchema } from "../../runtime/run-config.js";
import {
  type SqliteLocalState,
  createSqliteLocalState,
} from "../local-state-port.js";

const RUN = AgentRunIdSchema.parse("run_outbox_recovery");
const FIXED_DATE = "2026-05-30T00:00:00.000Z";

let tmpDir: string;
const handles: SqliteLocalState[] = [];

function openPlain(): SqliteLocalState {
  const port = createSqliteLocalState({ dir: tmpDir });
  handles.push(port);
  return port;
}

// A commit-boundary batch item, shaped exactly as the desktop commit-projection
// sink enqueues it (one `message_timeline` item per boundary).
function commitBatchItem(commitSeq: number): ProjectionQueueItem {
  const idempotencyKey = commitBatchIdempotencyKey({
    agentRunId: RUN,
    commitSeq,
  });
  return ProjectionQueueItemSchema.parse({
    itemId: idempotencyKey,
    itemKind: "message_timeline",
    agentRunId: RUN,
    seq: commitSeq,
    idempotencyKey,
    payload: {
      eventType: "commit.batch",
      orgId: "org:conv_1",
      employeeId: "emp_1",
      conversationId: "conv_1",
      messageId: `assistant:${RUN}:${commitSeq}`,
      role: "assistant",
      kind: "tool",
      agentRunId: RUN,
      commitSeq,
      parts: [
        {
          messageId: `assistant:${RUN}:${commitSeq}:tool`,
          role: "assistant",
          kind: "tool",
          uiParts: [
            {
              type: "tool-send_email",
              toolCallId: "c1",
              state: "output-available",
              output: "sent",
            },
          ],
        },
      ],
    },
    enqueuedAt: FIXED_DATE,
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-outbox-recovery-"));
  handles.length = 0;
});

afterEach(() => {
  for (const h of handles) {
    try {
      h.close();
    } catch {
      // ignore
    }
  }
  handles.length = 0;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("projection outbox — recovery drain (P2)", () => {
  it("unflushed commit batches survive a crash and drain on next startup", async () => {
    // Enqueue two commit batches (e.g. a tool boundary then a turn-end
    // boundary) under the first handle, then "crash" before flushing.
    const first = openPlain();
    expect((await first.projectionQueue.enqueue(commitBatchItem(1))).isOk()).toBe(
      true,
    );
    expect((await first.projectionQueue.enqueue(commitBatchItem(2))).isOk()).toBe(
      true,
    );
    first.close();

    // Reopen and drain on startup. The drain sees both unflushed batches.
    const second = openPlain();
    const drained: string[] = [];
    const result = await second.projectionQueue.flush(async (items) => {
      for (const item of items) drained.push(item.itemId);
      return ok(undefined);
    });
    expect(result.isOk()).toBe(true);
    expect(drained).toEqual([
      commitBatchIdempotencyKey({ agentRunId: RUN, commitSeq: 1 }),
      commitBatchIdempotencyKey({ agentRunId: RUN, commitSeq: 2 }),
    ]);

    // After a successful drain the outbox is empty (a subsequent drain is a
    // no-op).
    const second2 = await second.projectionQueue.flush(async () => ok(undefined));
    expect(second2.isOk()).toBe(true);
    if (second2.isOk()) expect(second2.value.flushed).toBe(0);
  });

  it("a failed flush leaves every outbox row enqueued (never wiped)", async () => {
    const first = openPlain();
    for (let seq = 1; seq <= 3; seq += 1) {
      expect(
        (await first.projectionQueue.enqueue(commitBatchItem(seq))).isOk(),
      ).toBe(true);
    }

    // The drain handler fails (e.g. Convex offline). The queue must keep all
    // rows enqueued — we never wipe the outbox on a failed flush.
    const failed = await first.projectionQueue.flush(async () =>
      err({
        kind: "tool_error",
        toolName: "projection",
        code: "internal",
        message: "simulated offline flush failure",
      }),
    );
    expect(failed.isOk()).toBe(true);
    if (failed.isOk()) expect(failed.value.failed).toBe(3);

    // "Crash" + reopen — all 3 rows are still present and drain cleanly once
    // Convex is reachable again.
    first.close();
    const second = openPlain();
    const seen: string[] = [];
    const drained = await second.projectionQueue.flush(async (items) => {
      for (const item of items) seen.push(item.itemId);
      return ok(undefined);
    });
    expect(drained.isOk()).toBe(true);
    expect(seen.length).toBe(3);
  });
});
