import {
  ProjectionQueueItemSchema,
  type ProjectionQueueItem,
  type ProjectionQueuePort,
  type ProjectionQueueResult,
} from "../projection-queue-port.js";

function queueOk<T>(value: T): ProjectionQueueResult<T, unknown> {
  return {
    value,
    isOk(): boolean {
      return true;
    },
    isErr(): boolean {
      return false;
    },
  } as ProjectionQueueResult<T, unknown>;
}

function queueErr(error: unknown): ProjectionQueueResult<never, unknown> {
  return {
    error,
    isOk(): boolean {
      return false;
    },
    isErr(): boolean {
      return true;
    },
  } as ProjectionQueueResult<never, unknown>;
}

function projectionIdempotencyKey(item: ProjectionQueueItem): string {
  return item.idempotencyKey ?? `${item.agentRunId}:${item.seq}:${item.itemKind}`;
}

export function createTestProjectionQueue(): ProjectionQueuePort {
  const items: ProjectionQueueItem[] = [];
  const queuedKeys = new Set<string>();

  return {
    async enqueue(item) {
      const parsed = ProjectionQueueItemSchema.safeParse(item);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return queueErr({
          kind: "validation_error",
          path: first?.path ?? [],
          message: first?.message ?? "invalid projection queue item",
        });
      }
      const key = projectionIdempotencyKey(parsed.data);
      if (queuedKeys.has(key)) {
        return queueOk(undefined);
      }
      queuedKeys.add(key);
      items.push({ ...parsed.data, idempotencyKey: key });
      return queueOk(undefined);
    },
    async flush(handler, opts) {
      const maxBatch = opts?.maxBatch ?? 100;
      if (maxBatch <= 0) {
        return queueErr({
          kind: "validation_error",
          path: ["maxBatch"],
          message: "maxBatch must be positive",
        });
      }
      const batch = items.slice(0, maxBatch);
      if (batch.length === 0) {
        return queueOk({ flushed: 0, failed: 0 });
      }
      const handlerResult = await handler(batch);
      if (handlerResult.isErr()) {
        return queueOk({ flushed: 0, failed: batch.length });
      }
      items.splice(0, batch.length);
      for (const item of batch) {
        queuedKeys.delete(projectionIdempotencyKey(item));
      }
      return queueOk({ flushed: batch.length, failed: 0 });
    },
    async deadCount() {
      return queueOk(0);
    },
  };
}
