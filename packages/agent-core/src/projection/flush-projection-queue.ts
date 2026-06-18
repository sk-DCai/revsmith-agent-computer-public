// Phase 08 Chunk 5: projection-queue → Convex flusher.
//
// `flushProjectionQueue` pulls one batch from the shared `ProjectionQueuePort`,
// dispatches each item to the matching `ConvexProjectionWriter` method, and
// applies a bounded exponential-backoff retry on `transient` errors only.
// Validation / permission / not_found / internal errors are TERMINAL — they
// count toward `failed` but do not loop.
//
// Design notes:
//   - Per `projection-queue-contract.md`, the underlying queue is the durable
//     ledger of pending writes. We never delete items from the queue directly —
//     we hand the batch to the queue's `flush(handler)` and the queue removes
//     them on handler success. If ANY item in the batch fails
//     terminally, the handler still returns ok (so the batch is removed) but
//     our return value's `failed` count reflects the terminal failures. The
//     event log retains the source event; the projection queue retries are
//     bounded by `retryPolicy.maxAttempts` and per-item.
//   - Idempotency: each writer call carries the `(agentRunId, seq, kind)`
//     dedup key. Repeated flushes of the same logical event are safe.

import {
  AgentRunEventSchema,
  type AgentRunEvent,
} from "@revsmith/capability-protocol";
import type {
  ProjectionQueueItem,
  ProjectionQueuePort,
  ProjectionQueueResult,
} from "./projection-queue-port.js";
import { ArtifactDraftSchema } from "../artifact-promotion/artifact-draft.js";
import { err, ok, type Result } from "../shared/result.js";
import { PromotedTaskDraftSchema } from "../task-promotion/promoted-task-draft.js";
import { mapApprovalOrInterruptEvent } from "./event-mappers/approval-or-interrupt-mapper.js";
import { mapArtifactMetadataEvent } from "./event-mappers/artifact-metadata-mapper.js";
import { mapAuditEvent } from "./event-mappers/audit-event-mapper.js";
import { mapMessageTimelineEvent } from "./event-mappers/message-timeline-mapper.js";
import { mapResultRefMetadataEvent } from "./event-mappers/result-ref-metadata-mapper.js";
import { mapTaskOrProjectEvent } from "./event-mappers/task-or-project-mapper.js";
import {
  isTransient,
  type ProjectionError,
  toProjectionError,
} from "./projection-error.js";
import {
  buildIdempotencyKey,
  type ConvexProjectionWriter,
  type IdempotencyKey,
  type ProjectionContext,
} from "./projection-writer-port.js";
import {
  ApprovalOrInterruptInputSchema,
  DeliveryOutboxInputSchema,
  MemoryMutationInputSchema,
  MessageTimelineInputSchema,
} from "./event-mappers/family-inputs.js";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 200;
const DEFAULT_MAX_DELAY_MS = 2000;

export interface RetryPolicy {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

export interface FlushOptions {
  readonly queue: ProjectionQueuePort;
  readonly writer: ConvexProjectionWriter;
  readonly context: ProjectionContext;
  readonly retryPolicy?: RetryPolicy;
  readonly abortSignal?: AbortSignal;
  readonly maxBatch?: number;
  /** Injection point for tests — defaults to `Date.now`. */
  readonly clock?: () => number;
  /** Injection point for tests — defaults to a real `setTimeout` wrapper. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface FlushSummary {
  readonly flushed: number;
  readonly failed: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const PROJECTION_QUEUE_HANDLER_OK: ProjectionQueueResult<void, unknown> = {
  value: undefined,
  isOk(): boolean {
    return true;
  },
  isErr(): boolean {
    return false;
  },
} as ProjectionQueueResult<void, unknown>;

const PROJECTION_QUEUE_HANDLER_FAILED: ProjectionQueueResult<void, unknown> = {
  error: {
    kind: "validation_error",
    path: ["projection_queue"],
    message: "projection batch contains failed or unprocessed items",
  },
  isOk(): boolean {
    return false;
  },
  isErr(): boolean {
    return true;
  },
} as ProjectionQueueResult<void, unknown>;

function backoffDelay(
  attempt: number,
  baseMs: number,
  maxMs: number,
): number {
  // Bounded exponential: base, 2*base, 4*base, ... capped at maxMs.
  const expo = baseMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(maxMs, expo);
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted);
}

function parseEvent(payload: unknown): AgentRunEvent | null {
  const parsed = AgentRunEventSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

async function writeForItem(
  item: ProjectionQueueItem,
  event: AgentRunEvent,
  writer: ConvexProjectionWriter,
  context: ProjectionContext,
  idempotencyKey: IdempotencyKey,
): Promise<Result<void, ProjectionError>> {
  switch (item.itemKind) {
    case "message_timeline": {
      const input = mapMessageTimelineEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce message_timeline projection`,
        });
      }
      return writer.writeMessageTimeline(input, idempotencyKey);
    }
    case "task_or_project": {
      const input = mapTaskOrProjectEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce task_or_project projection`,
        });
      }
      return writer.writeTaskOrProject(input, idempotencyKey);
    }
    case "artifact_metadata": {
      const input = mapArtifactMetadataEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce artifact_metadata projection`,
        });
      }
      return writer.writeArtifactMetadata(input, idempotencyKey);
    }
    case "result_ref_metadata": {
      const input = mapResultRefMetadataEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce result_ref_metadata projection`,
        });
      }
      return writer.writeResultRefMetadata(input, idempotencyKey);
    }
    case "approval_or_interrupt": {
      const input = mapApprovalOrInterruptEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce approval_or_interrupt projection`,
        });
      }
      return writer.writeApprovalOrInterrupt(input, idempotencyKey);
    }
    case "audit_event": {
      const input = mapAuditEvent(event, context);
      if (input === null) {
        return err({
          kind: "validation",
          message: `event ${event.type} cannot produce audit_event projection`,
        });
      }
      return writer.writeAuditEvent(input, idempotencyKey);
    }
    case "delivery_outbox":
      // delivery_outbox is a DIRECT-payload family (channel routing enqueues a
      // fully-formed `DeliveryOutboxInput`, not an agent-run event to map). It
      // is handled by `writeDirectPayloadForItem`; the event-mapper path never
      // applies. (The old always-null `mapDeliveryOutboxEvent` was deleted in
      // the C1 cutover; the live owner is Convex `outboxRouting`.)
      return err({
        kind: "validation",
        message: "delivery_outbox is a direct-payload family, not event-mapped",
      });
    case "memory_mutation":
      // memory_mutation is a DIRECT-payload family (the harness enqueues a
      // fully-formed memory op, not an agent-run event to map). It is handled by
      // `writeDirectPayloadForItem`; the event-mapper path never applies.
      return err({
        kind: "validation",
        message: "memory_mutation is a direct-payload family, not event-mapped",
      });
  }
}

async function writeDirectPayloadForItem(
  item: ProjectionQueueItem,
  writer: ConvexProjectionWriter,
  idempotencyKey: IdempotencyKey,
): Promise<Result<void, ProjectionError> | null> {
  switch (item.itemKind) {
    case "task_or_project": {
      const parsed = PromotedTaskDraftSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeTaskOrProject(parsed.data, idempotencyKey);
    }
    case "artifact_metadata": {
      const parsed = ArtifactDraftSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeArtifactMetadata(parsed.data, idempotencyKey);
    }
    case "delivery_outbox": {
      const parsed = DeliveryOutboxInputSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeDeliveryOutbox(parsed.data, idempotencyKey);
    }
    case "approval_or_interrupt": {
      // C3 (cutover): the desktop suspend boundary enqueues a fully-formed
      // `approval.requested` DIRECT payload (org/conversation/employee live on
      // the row, NOT on the projection context — the desktop flush drains with a
      // sentinel context). This lets the approval STATE reach Convex at suspend
      // without an event→context mapping. The cloud/worker path still uses the
      // event-mapped branch in `writeForItem`; only desktop direct payloads land
      // here.
      const parsed = ApprovalOrInterruptInputSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeApprovalOrInterrupt(parsed.data, idempotencyKey);
    }
    case "memory_mutation": {
      // P5 — desktop-origin memory edits ride a direct payload (a fully-formed
      // memory op), not an agent-run event. Parse + route to the memory writer.
      const parsed = MemoryMutationInputSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeMemoryMutation(parsed.data, idempotencyKey);
    }
    case "message_timeline": {
      // The desktop suspend/turn-commit boundary enqueues a fully-formed
      // `commit.batch` MessageTimelineInput DIRECT payload (not an AgentRunEvent
      // — `parseEvent` returns null for it). Without this case the desktop
      // `message_timeline` drain returns null → "payload is not an AgentRunEvent
      // or supported direct projection payload", failing EVERY message flush and
      // blocking the FIFO outbox. The cloud path still maps from an event via
      // `writeForItem`.
      const parsed = MessageTimelineInputSchema.safeParse(item.payload);
      if (!parsed.success) return null;
      return writer.writeMessageTimeline(parsed.data, idempotencyKey);
    }
    case "result_ref_metadata":
    case "audit_event":
      return null;
  }
}

async function dispatchWithRetry(
  item: ProjectionQueueItem,
  writer: ConvexProjectionWriter,
  context: ProjectionContext,
  policy: Required<RetryPolicy>,
  sleep: (ms: number) => Promise<void>,
  abortSignal: AbortSignal | undefined,
): Promise<Result<void, ProjectionError>> {
  const event = parseEvent(item.payload);
  const idempotencyKey = buildIdempotencyKey({
    agentRunId: item.agentRunId,
    seq: item.seq,
    itemKind: item.itemKind,
  });
  if (idempotencyKey === null) {
    return err({
      kind: "validation",
      message: `cannot build idempotency key for item ${item.itemId}`,
    });
  }

  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    attempt += 1;
    if (isAborted(abortSignal)) {
      return err({
        kind: "internal",
        message: "flush aborted by caller",
      });
    }
    let result: Result<void, ProjectionError>;
    try {
      const directResult =
        event === null
          ? await writeDirectPayloadForItem(item, writer, idempotencyKey)
          : null;
      result =
        directResult ??
        (event === null
          ? err({
              kind: "validation",
              message: `projection-queue item ${item.itemId} payload is not an AgentRunEvent or supported direct projection payload`,
            })
          : await writeForItem(item, event, writer, context, idempotencyKey));
    } catch (caught: unknown) {
      result = err(toProjectionError(caught));
    }
    if (result.ok) return result;
    if (!isTransient(result.error)) return result;
    if (attempt >= policy.maxAttempts) return result;
    if (isAborted(abortSignal)) return result;
    const delayMs = backoffDelay(attempt, policy.baseDelayMs, policy.maxDelayMs);
    await sleep(delayMs);
  }
}

/**
 * Drain one batch from `queue` and project each item to Convex via `writer`.
 * Returns counts; the queue's own ledger is the source of truth for items
 * that have not yet flushed.
 */
export async function flushProjectionQueue(
  options: FlushOptions,
): Promise<Result<FlushSummary, ProjectionError>> {
  const policy: Required<RetryPolicy> = {
    maxAttempts: options.retryPolicy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    baseDelayMs: options.retryPolicy?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
    maxDelayMs: options.retryPolicy?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
  };
  if (policy.maxAttempts < 1) {
    return err({
      kind: "validation",
      message: "retryPolicy.maxAttempts must be >= 1",
    });
  }
  const sleep = options.sleep ?? defaultSleep;

  let flushed = 0;
  let failed = 0;
  let batchRejected = false;

  const handlerResult = await options.queue.flush(
    async (batch) => {
      for (const item of batch) {
        if (isAborted(options.abortSignal)) {
          batchRejected = true;
          break;
        }
        const itemResult = await dispatchWithRetry(
          item,
          options.writer,
          options.context,
          policy,
          sleep,
          options.abortSignal,
        );
        if (itemResult.ok) {
          flushed += 1;
        } else {
          failed += 1;
          if (isTransient(itemResult.error)) {
            batchRejected = true;
            break;
          }
        }
      }
      // Return an error only when a transient failure or abort left part of the
      // batch unprocessed. Terminal per-item failures (validation, permission,
      // not_found, internal) are counted and acknowledged so stale rows cannot
      // starve newer projection work behind them.
      return batchRejected
        ? PROJECTION_QUEUE_HANDLER_FAILED
        : PROJECTION_QUEUE_HANDLER_OK;
    },
    { maxBatch: options.maxBatch },
  );

  if (handlerResult.isErr()) {
    return err(toProjectionError(handlerResult.error));
  }
  if (handlerResult.isOk() && batchRejected) {
    return ok({ flushed: 0, failed: Math.max(failed, 1) });
  }
  return ok({ flushed, failed });
}
