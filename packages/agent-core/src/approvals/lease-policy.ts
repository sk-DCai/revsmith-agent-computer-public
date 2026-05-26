// Phase 09 — lease policy.
//
// `runGated` is the tool-execution wrapper that takes an
// already-classified call (from `approval-policy.ts` + classifier) and
// drives the durable gated-tool state machine through `LeasePort`.
//
// State sequence:
//   begin → "approved"           → claim → executor → complete → ok(result)
//   begin → "requires_approval"  → return interrupt (caller raises hook)
//   begin → "already_succeeded"  → return cached result (no executor call)
//   begin → "denied"             → return typed denial (no throw)
//   begin → "failed"             → return typed failure
//
// Idempotency:
//   Keyed on `idempotencyKey`. The Convex side dedupes; this orchestrator
//   never makes a duplicate `claim`/`complete` call within one process.
//
// Cancellation:
//   On executor throw OR claim/complete failure, `runGated` calls
//   `LeasePort.deny` to free the lease and surface a typed error. This
//   matches the Convex schema: lease state must transition to
//   `denied|failed` rather than be left dangling.

import { err, ok, type Result } from "../memory/write/result.js";
import type { ApprovalId, GrantId } from "./grant-port.js";
import type {
  IdempotencyKey,
  LeaseBeginRequest,
  LeaseHookToken,
  LeasePort,
} from "./lease-port.js";

export type RunGatedError =
  | { readonly kind: "denied"; readonly reason?: string }
  | { readonly kind: "failed"; readonly reason?: string }
  | {
      readonly kind: "requires_approval";
      readonly approvalId: ApprovalId;
      readonly hookToken: LeaseHookToken;
      readonly idempotencyKey: IdempotencyKey;
    };

export type RunGatedSuccess<T> = {
  readonly kind: "executed" | "cached";
  readonly idempotencyKey: IdempotencyKey;
  readonly grantId?: GrantId;
  readonly value: T;
};

export type RunGatedOutcome<T> = Result<RunGatedSuccess<T>, RunGatedError>;

export type GatedExecutor<T> = (gate: {
  readonly idempotencyKey: IdempotencyKey;
  readonly leaseToken: import("./lease-port.js").LeaseToken;
}) => Promise<T>;

export interface RunGatedArgs<T> {
  readonly port: LeasePort;
  readonly request: LeaseBeginRequest;
  readonly leaseMs: number;
  readonly executor: GatedExecutor<T>;
}

export async function runGated<T>(args: RunGatedArgs<T>): Promise<RunGatedOutcome<T>> {
  const begin = await args.port.begin(args.request);

  if (begin.state === "already_succeeded") {
    return ok({
      kind: "cached",
      idempotencyKey: begin.idempotencyKey,
      value: begin.result as T,
    });
  }

  if (begin.state === "denied") {
    return err({
      kind: "denied",
      ...(begin.reason !== undefined ? { reason: begin.reason } : {}),
    });
  }

  if (begin.state === "failed") {
    return err({
      kind: "failed",
      ...(begin.error !== undefined ? { reason: begin.error } : {}),
    });
  }

  if (begin.state === "requires_approval") {
    return err({
      kind: "requires_approval",
      approvalId: begin.approvalId,
      hookToken: begin.hookToken,
      idempotencyKey: begin.idempotencyKey,
    });
  }

  // approved → claim → execute → complete
  const claim = await args.port.claim({
    orgId: args.request.orgId,
    idempotencyKey: args.request.idempotencyKey,
    leaseMs: args.leaseMs,
  });

  if (claim.state === "already_succeeded") {
    return ok({
      kind: "cached",
      idempotencyKey: claim.idempotencyKey,
      value: claim.result as T,
    });
  }

  if (claim.state !== "claimed") {
    // The Convex side reports "running" only when a different lease
    // already owns the row; "waiting_approval" means the engine reached
    // claim before approval was granted; "denied"/"failed" pass through.
    if (claim.state === "denied") {
      return err({
        kind: "denied",
        ...(claim.reason !== undefined ? { reason: claim.reason } : {}),
      });
    }
    return err({
      kind: "failed",
      reason: claim.reason ?? `lease_unavailable_${claim.state}`,
    });
  }

  // claim.state === "claimed"
  const { leaseToken } = claim;

  let value: T;
  try {
    value = await args.executor({
      idempotencyKey: claim.idempotencyKey,
      leaseToken,
    });
  } catch (executorError) {
    // Free the lease so a follow-up retry can re-claim. If `deny` itself
    // throws (e.g. transient Convex failure), swallow it — the original
    // executor error is the more actionable signal. The Convex lease
    // expires on its own (`leaseExpiresAt`), so a stuck row is bounded.
    try {
      await args.port.deny({
        orgId: args.request.orgId,
        idempotencyKey: claim.idempotencyKey,
        reason: errorMessage(executorError),
      });
    } catch {
      // intentional swallow — see comment above.
    }
    return err({
      kind: "failed",
      reason: errorMessage(executorError),
    });
  }

  // `complete` advances state to succeeded; if it fails the result is
  // lost. We surface that as a typed failure rather than a thrown
  // exception so the caller can decide whether to retry.
  try {
    await args.port.complete({
      orgId: args.request.orgId,
      idempotencyKey: claim.idempotencyKey,
      leaseToken,
      result: value,
    });
  } catch (completeError) {
    return err({
      kind: "failed",
      reason: errorMessage(completeError),
    });
  }

  const result: RunGatedSuccess<T> = {
    kind: "executed",
    idempotencyKey: claim.idempotencyKey,
    value,
    ...(begin.grantId !== undefined ? { grantId: begin.grantId } : {}),
  };
  return ok(result);
}

function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message.slice(0, 256);
  if (typeof value === "string") return value.slice(0, 256);
  return "unknown_executor_error";
}
