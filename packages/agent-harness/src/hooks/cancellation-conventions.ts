// Cancellation conventions for the agent harness.
//
// The concrete `CancellationToken` lives in `../runtime/cancellation.ts` and
// is not re-defined here. This module ships:
//   - `linkCancellationToAbortSignal(token, external)` -> wires an external
//     `AbortSignal` (e.g. the writable controller signal owned by the host)
//     into the harness cancellation token so that aborting the writable
//     cancels the run with reason="external".
//   - `assertNotCancelled(token)` -> typed boundary check used by tools and
//     workflow steps at each I/O boundary.
//   - `CancellationConventions` -> a JSDoc constants object documenting the
//     conventions tools must follow.

import { type Result, err, ok } from "neverthrow";
import { type CancellationToken } from "../runtime/cancellation.js";
import type { HarnessError } from "../runtime/errors.js";

/**
 * Subscribe the harness cancellation token to an external `AbortSignal`.
 *
 * When the external signal aborts, the token is cancelled with
 * `reason="external"`. The returned function unlinks the subscription and
 * should be called once the linked work is done (e.g. tool completion,
 * stream close) to avoid leaking listeners. If the external signal has
 * already aborted at link time, the token is cancelled immediately and the
 * returned unlink function is a no-op.
 */
export function linkCancellationToAbortSignal(
  token: CancellationToken,
  external: AbortSignal,
): () => void {
  if (external.aborted) {
    token.cancel("external");
    return () => undefined;
  }

  const listener = (): void => {
    token.cancel("external");
  };
  external.addEventListener("abort", listener, { once: true });
  return () => {
    external.removeEventListener("abort", listener);
  };
}

/**
 * Boundary check. Tools and workflow steps call this before and after each
 * I/O boundary; if the token is cancelled, the call returns a typed
 * `cancelled` HarnessError instead of an `ok`.
 */
export function assertNotCancelled(
  token: CancellationToken,
): Result<void, HarnessError> {
  if (token.isCancelled()) {
    return err({
      kind: "cancelled",
      reason: token.reason() ?? "user_aborted",
    });
  }
  return ok(undefined);
}

/**
 * Documented conventions for cancellation. These are enforced by code review,
 * not by the type system. The strings are exported so the conventions can be
 * surfaced in error messages, docs, or telemetry without drift.
 */
export const CancellationConventions = {
  TOOLS_MUST_CHECK_AT_IO_BOUNDARIES:
    "Tools MUST call `assertNotCancelled(token)` before and after each I/O boundary.",
  STREAM_CANCELLED_BY_ABORTING_WRITABLE:
    "DurableAgent stream cancellation is signaled by aborting the writable's controller; the harness links that signal via `linkCancellationToAbortSignal`.",
  RESUMED_RUNS_REQUIRE_FRESH_TOKEN:
    "Resumed runs MUST validate that the cancellation token is fresh (not pre-cancelled from a prior turn) before proceeding.",
} as const;

export type CancellationConvention =
  (typeof CancellationConventions)[keyof typeof CancellationConventions];
