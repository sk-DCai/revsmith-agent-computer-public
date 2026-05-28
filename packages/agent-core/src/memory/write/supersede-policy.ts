// Memory supersede policy — guards the call to `MemoryStorePort.supersede`.
//
// Layered on top of `evaluateWrite` so the replacement row faces the same
// provenance/sensitive-data gates as a fresh write. Pin guard is enforced
// here: when the existing row is `pinnedByUser === true` and the caller is
// an agent, supersession is rejected. User callers may override their own
// pins.
//
// Phase 07 does not ship an in-place edit method on the port. Per the
// locked decisions, when the replacement carries no shape change (content,
// type, modality identical to the existing row) we return `noop` rather
// than create churn. A future phase may introduce in-place editing for
// metadata-only updates (e.g. confidence drift, last-confirmed bump); this
// policy is the place to wire it in.

import type { MemoryItem, MemoryItemDraft, MemoryStorePort } from "../memory-store-port.js";
import { err, ok, type Result } from "../../shared/result.js";
import { evaluateWrite, type WritePolicyError } from "./write-policy.js";

export type SupersedeError =
  | WritePolicyError
  | { code: "not_found"; existingId: string }
  | { code: "cross_scope_rejected"; existingId: string }
  | { code: "noop_no_shape_change" };

export interface SupersedeInput {
  readonly existingId: string;
  readonly replacementDraft: MemoryItemDraft;
  readonly callerKind: "user" | "agent";
  readonly now: number;
}

export type SupersedeDecision =
  | {
      readonly kind: "supersede";
      readonly existingId: string;
      readonly replacementDraft: MemoryItemDraft;
    }
  | { readonly kind: "noop"; readonly reason: "no_shape_change" };

function shapeChanged(
  existing: MemoryItem,
  replacement: MemoryItemDraft,
): boolean {
  return (
    existing.content !== replacement.content ||
    existing.type !== replacement.type ||
    existing.modality !== replacement.modality
  );
}

/**
 * Pure-ish evaluation: reads the existing row through the store (no writes),
 * then decides between `supersede` and `noop`. All error paths bubble up
 * structured `Result.err` envelopes.
 */
export async function evaluateSupersede(
  input: SupersedeInput,
  store: MemoryStorePort,
): Promise<Result<SupersedeDecision, SupersedeError>> {
  const existing = await store.getById(input.existingId);
  if (existing === null) {
    return err({ code: "not_found", existingId: input.existingId });
  }

  // Tenancy guard. `MemoryStorePort.getById` is unscoped this phase; the
  // policy must refuse to supersede across (orgId, employeeId) boundaries so
  // an agent caller cannot mutate another tenant's row by supplying an
  // existingId from elsewhere. Phase 03's Convex adapter should enforce the
  // same check at the query level.
  if (
    existing.orgId !== input.replacementDraft.orgId ||
    existing.employeeId !== input.replacementDraft.employeeId
  ) {
    return err({ code: "cross_scope_rejected", existingId: existing.id });
  }

  if (existing.pinnedByUser && input.callerKind === "agent") {
    return err({ code: "pin_protected", existingId: existing.id });
  }

  const writeDecision = evaluateWrite({
    draft: input.replacementDraft,
    callerKind: input.callerKind,
    now: input.now,
  });
  if (!writeDecision.ok) {
    return writeDecision;
  }

  const normalizedReplacement = writeDecision.value.draft;
  if (!shapeChanged(existing, normalizedReplacement)) {
    return ok({ kind: "noop", reason: "no_shape_change" });
  }

  return ok({
    kind: "supersede",
    existingId: existing.id,
    replacementDraft: normalizedReplacement,
  });
}

export interface AppliedSupersede {
  readonly superseded: MemoryItem;
  readonly replacement: MemoryItem;
}

/**
 * Run {@link evaluateSupersede} and, on a `supersede` decision, call
 * `store.supersede(...)`. On a `noop` decision, returns an error envelope so
 * callers can branch — the alternative (a silently-ok noop) hides intent.
 */
export async function applySupersede(
  input: SupersedeInput,
  store: MemoryStorePort,
): Promise<Result<AppliedSupersede, SupersedeError>> {
  const decision = await evaluateSupersede(input, store);
  if (!decision.ok) {
    return decision;
  }
  if (decision.value.kind === "noop") {
    return err({ code: "noop_no_shape_change" });
  }
  const applied = await store.supersede(
    decision.value.existingId,
    decision.value.replacementDraft,
  );
  return ok({
    superseded: applied.superseded,
    replacement: applied.replacement,
  });
}
