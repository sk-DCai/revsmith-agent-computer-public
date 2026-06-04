// Projection queue implementation.
//
// Per DP-04-j (LOCKED) and docs/contracts/projection-queue-contract.md, Phase
// 04 ships an append-only `enqueue(item)` + `flush(handler)` hook contract
// only. The concrete projection writer that consumes the queue lives in
// Phase 08 `packages/agent-core/src/projection`.

import { type Result, err, ok } from "neverthrow";
// P5 projection-family VALUE schemas now live in the protocol-only
// `@revsmith/capability-protocol` leaf (W1-L3 boundary move). Re-exported below
// so existing harness-internal importers and the harness barrel keep their
// paths. The neutral queue port contract is also protocol-owned; harness exports
// a HarnessError-specialized alias for its concrete local-state implementations.
import {
  type ProjectionFlushOptions,
  type ProjectionFlushResult,
  type ProjectionItemKind,
  ProjectionItemKindSchema,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
  type ProjectionQueuePort as ProtocolProjectionQueuePort,
} from "@revsmith/capability-protocol";
import type { HarnessError } from "../runtime/errors.js";

export type ProjectionFlushHandler =
  (items: ReadonlyArray<ProjectionQueueItem>) => Promise<Result<void, HarnessError>>;
export type ProjectionQueuePort = Omit<
  ProtocolProjectionQueuePort<HarnessError>,
  "enqueue" | "flush" | "deadCount"
> & {
  enqueue(item: ProjectionQueueItem): Promise<Result<void, HarnessError>>;
  flush(
    handler: ProjectionFlushHandler,
    opts?: ProjectionFlushOptions,
  ): Promise<Result<ProjectionFlushResult, HarnessError>>;
  deadCount(): Promise<Result<number, HarnessError>>;
};

export {
  type ProjectionItemKind,
  ProjectionItemKindSchema,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
  type ProjectionFlushOptions,
  type ProjectionFlushResult,
};

const DEFAULT_MAX_BATCH = 100;

function projectionIdempotencyKey(item: ProjectionQueueItem): string {
  return item.idempotencyKey ?? `${item.agentRunId}:${item.seq}:${item.itemKind}`;
}

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

/**
 * In-memory FIFO projection queue. On handler success the flushed items are
 * removed from the queue; on handler error the items remain and the returned
 * `failed` count reflects the batch size. For tests only - Phase 05 will back
 * this with SQLite using the same interface.
 */
export function createInMemoryProjectionQueue(): ProjectionQueuePort {
  // Mutable internal array; external readers never see this reference.
  const items: ProjectionQueueItem[] = [];
  const queuedKeys = new Set<string>();

  return {
    async enqueue(
      item: ProjectionQueueItem,
    ): Promise<Result<void, HarnessError>> {
      const parsed = ProjectionQueueItemSchema.safeParse(item);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return err({
          kind: "validation_error",
          path: first ? normalizePath(first.path) : [],
          message: first ? first.message : "invalid projection queue item",
        });
      }
      const key = projectionIdempotencyKey(parsed.data);
      if (queuedKeys.has(key)) {
        return ok(undefined);
      }
      queuedKeys.add(key);
      items.push({ ...parsed.data, idempotencyKey: key });
      return ok(undefined);
    },
    async flush(
      handler: ProjectionFlushHandler,
      opts?: ProjectionFlushOptions,
    ): Promise<Result<ProjectionFlushResult, HarnessError>> {
      const maxBatch = opts?.maxBatch ?? DEFAULT_MAX_BATCH;
      if (maxBatch <= 0) {
        return err({
          kind: "validation_error",
          path: ["maxBatch"],
          message: "maxBatch must be positive",
        });
      }
      if (items.length === 0) {
        return ok({ flushed: 0, failed: 0 });
      }
      const batch = items.slice(0, maxBatch);
      const handlerResult = await handler(batch);
      if (handlerResult.isErr()) {
        // Items remain in the queue on handler failure.
        return ok({ flushed: 0, failed: batch.length });
      }
      // Remove only the flushed batch (preserves FIFO order for subsequent
      // enqueues that may have happened concurrently).
      items.splice(0, batch.length);
      for (const item of batch) {
        queuedKeys.delete(projectionIdempotencyKey(item));
      }
      return ok({ flushed: batch.length, failed: 0 });
    },
    async deadCount(): Promise<Result<number, HarnessError>> {
      // The in-memory queue validates on enqueue and stores parsed items, so it
      // can never quarantine a corrupt row. Always reports zero. The SQLite
      // queue is the one that can dead-letter unparseable rows.
      return ok(0);
    },
  };
}
