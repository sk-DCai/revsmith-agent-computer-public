// Phase 08: shared projection-queue error mapper.
//
// Core consumes projection queues through a structural port. The concrete queue
// may be harness-backed, in-memory, SQLite-backed, or test-only; its `Err`
// payload is intentionally unknown at the core boundary. This module owns the
// runtime-safe extraction and redaction of caller-facing messages so projection
// handlers share one implementation.

import type { ProjectionError } from "../projection/projection-error.js";

const MAX_FORWARDED_MESSAGE_CHARS = 256;

interface ProjectionQueueErrorShape {
  readonly kind?: unknown;
  readonly message?: unknown;
}

/**
 * Map a projection queue `Err` payload to a typed `ProjectionError`.
 *
 * Validation variants become `kind: "validation"` so the
 * flusher will not retry. Anything else maps to `kind: "internal"`.
 *
 * The queue error `message` is bounded to 256 chars to avoid
 * forwarding rich provider/Convex error detail through the projection
 * surface (privacy contract: server errors must be redacted before
 * exposure to model/UI).
 */
export function extractProjectionQueueError(
  raw: unknown,
  validationFallback: string,
  internalFallback = "queue enqueue failed",
): ProjectionError {
  const queueErr: ProjectionQueueErrorShape =
    raw !== null && typeof raw === "object"
      ? (raw as ProjectionQueueErrorShape)
      : {};

  const kind = typeof queueErr.kind === "string" ? queueErr.kind : undefined;
  const rawMsg =
    typeof queueErr.message === "string" ? queueErr.message : undefined;
  const safeMsg =
    rawMsg !== undefined && rawMsg.length <= MAX_FORWARDED_MESSAGE_CHARS
      ? rawMsg
      : undefined;

  if (kind === "validation_error") {
    return {
      kind: "validation",
      message: safeMsg ?? validationFallback,
    };
  }

  return {
    kind: "internal",
    message: safeMsg ?? internalFallback,
  };
}
