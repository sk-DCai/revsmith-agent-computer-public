// Phase 08: shared harness queue-error mapper.
//
// `ProjectionQueuePort.enqueue` returns a neverthrow `Result` whose `Err`
// branch carries a harness error object. Handlers in chunks 6/7/9 used to
// reach into that error via `as unknown as { error: { kind?, message? } }`,
// which silently breaks if the harness shape changes (e.g. neverthrow
// version bump) and leaves the field-access path unguarded. This module
// owns the runtime-safe extraction and the redaction of caller-facing
// messages so all three handlers share one implementation.

import type { ProjectionError } from "../projection/projection-error.js";

const MAX_FORWARDED_MESSAGE_CHARS = 256;

interface HarnessErrorShape {
  readonly kind?: unknown;
  readonly message?: unknown;
}

/**
 * Map a harness queue `Err` payload to a typed `ProjectionError`.
 *
 * Validation variants from the harness become `kind: "validation"` so the
 * flusher will not retry. Anything else maps to `kind: "internal"`.
 *
 * The `message` from the harness is bounded to 256 chars to avoid
 * forwarding rich provider/Convex error detail through the projection
 * surface (privacy contract: server errors must be redacted before
 * exposure to model/UI).
 */
export function extractHarnessQueueError(
  raw: unknown,
  validationFallback: string,
  internalFallback = "queue enqueue failed",
): ProjectionError {
  const harnessErr: HarnessErrorShape =
    raw !== null && typeof raw === "object" ? (raw as HarnessErrorShape) : {};

  const kind = typeof harnessErr.kind === "string" ? harnessErr.kind : undefined;
  const rawMsg =
    typeof harnessErr.message === "string" ? harnessErr.message : undefined;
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
