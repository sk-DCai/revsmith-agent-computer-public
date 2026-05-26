// Phase 08 Chunk 5: approval_or_interrupt event mapper.
//
// Target Convex mutations:
//   - `internal.approvals.internalRequestFromWorkflow` for approval.requested
//     / interrupt.created (when kind == "approval"). Requires `orgId`,
//     `intent`, `args`, `hookToken`.
//   - `internal.approvals.internalResolve` for approval.resolved (requires
//     `approvalId`, `status`, `userId`, `resolvedVia`).
//   - No direct target for interrupt.resumed — the workflow runtime resumes
//     the hook on its own; Convex sees a downstream `approval.resolved` or
//     a task status patch. The mapper still emits an input so audit chunks
//     can record it; the writer treats it as a no-op.
//
// Risks surfaced in worker report (CRITICAL — see report Risks block):
//   - `internalRequestFromWorkflow` REQUIRES `hookToken`. The harness
//     `ApprovalRequestedPayloadSchema` does NOT carry a hook token; only
//     `InterruptCreatedPayloadSchema` does. For `approval.requested` events
//     the mapper has NO hook token available. We fall back to using the
//     `interruptId` as the hook token — this is a degraded mapping and
//     may not match the workflow's actual hook handle. Surfaced for
//     orchestrator review; resolution is either:
//       (a) widen ApprovalRequestedPayloadSchema to include `hookToken`
//           (a Phase 04 hotfix), or
//       (b) require enqueuers to also emit an `interrupt.created` event
//           before `approval.requested`, and have the writer reconcile.
//   - `internalResolve` requires `approvalId: Id<"approvals">`. The
//     harness `ApprovalResolvedPayloadSchema` carries `interruptId`, not
//     the Convex `approvalId`. The mapping is 1:1 in the current product
//     flow (one approval per interrupt) but the Convex side may reject
//     with `not_found` if no row exists for the interruptId. The
//     projector classifies that as `not_found` and does not retry.
//   - Payloads are display-safe — the harness already redacted tool args
//     via `redactToolArgsForDisplay`. We pass `summary` (bounded to 2000
//     chars) through as the audit-friendly description.

import type { AgentRunEvent } from "@revsmith/agent-harness";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type ApprovalOrInterruptInput,
  ApprovalOrInterruptInputSchema,
} from "./family-inputs.js";

type ApprovalOrInterruptEvent = Extract<
  AgentRunEvent,
  {
    type:
      | "approval.requested"
      | "approval.resolved"
      | "interrupt.created"
      | "interrupt.resumed";
  }
>;

function isApprovalOrInterruptEvent(
  event: AgentRunEvent,
): event is ApprovalOrInterruptEvent {
  return (
    event.type === "approval.requested" ||
    event.type === "approval.resolved" ||
    event.type === "interrupt.created" ||
    event.type === "interrupt.resumed"
  );
}

export function mapApprovalOrInterruptEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): ApprovalOrInterruptInput | null {
  if (!isApprovalOrInterruptEvent(event)) return null;

  const base = {
    orgId: context.orgId,
    employeeId: context.employeeId,
    conversationId: context.conversationId,
    taskId: context.taskId,
  } as const;

  let candidate: ApprovalOrInterruptInput;
  switch (event.type) {
    case "approval.requested":
      candidate = {
        ...base,
        eventType: "approval.requested",
        interruptId: event.payload.interruptId,
        approvalRef: event.payload.approvalRef,
        summary: event.payload.summary,
        // Degraded fallback: see Risks block above.
        hookToken: event.payload.interruptId,
      };
      break;
    case "approval.resolved":
      candidate = {
        ...base,
        eventType: "approval.resolved",
        interruptId: event.payload.interruptId,
        decision: event.payload.decision,
        actorId: event.payload.actor.id,
      };
      break;
    case "interrupt.created":
      candidate = {
        ...base,
        eventType: "interrupt.created",
        interruptId: event.payload.interruptId,
        interruptKind: event.payload.kind,
        hookToken: event.payload.hookToken,
      };
      break;
    case "interrupt.resumed":
      candidate = {
        ...base,
        eventType: "interrupt.resumed",
        interruptId: event.payload.interruptId,
      };
      break;
  }

  const parsed = ApprovalOrInterruptInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
