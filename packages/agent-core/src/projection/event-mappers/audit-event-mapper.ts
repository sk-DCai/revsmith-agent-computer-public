// Phase 08 Chunk 5: audit_event event mapper.
//
// Target Convex mutation: NONE (see Risks).
//
// Risks surfaced in worker report (CRITICAL):
//   - `packages/convex/convex/audit.ts` only exposes `recordAuthEvent`
//     (auth lifecycle) and `recordDesktopAction` (capability/workspace
//     lifecycle). NEITHER mutation accepts run.started / run.completed /
//     run.failed / run.cancelled as an `action` literal. The `action`
//     validators are `v.union(v.literal(...))` closed enums.
//   - The harness `event-log-contract.md` calls for run.* events to flow
//     into a product audit row, but no Convex mutation today accepts the
//     run.* action literals. The mapper still produces a typed input so
//     Chunk 6 / Phase 09 can wire a `recordRunAction` (or extend
//     `desktopAction` to include run.*) without re-shaping the projector.
//   - The default `createConvexProjectionWriter` writeAuditEvent impl in
//     this chunk is a NO-OP that returns ok(undefined). Surfaced for
//     orchestrator review.

import type { AgentRunEvent } from "@revsmith/capability-protocol";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type AuditEventInput,
  AuditEventInputSchema,
} from "./family-inputs.js";

type AuditRunEvent = Extract<
  AgentRunEvent,
  {
    type:
      | "run.started"
      | "run.completed"
      | "run.failed"
      | "run.cancelled";
  }
>;

function isAuditRunEvent(event: AgentRunEvent): event is AuditRunEvent {
  return (
    event.type === "run.started" ||
    event.type === "run.completed" ||
    event.type === "run.failed" ||
    event.type === "run.cancelled"
  );
}

function reasonFor(event: AuditRunEvent): string {
  switch (event.type) {
    case "run.started":
      return "run started";
    case "run.completed":
      return "run completed";
    case "run.failed": {
      const msg = (event.payload.error as { message?: unknown } | undefined)
        ?.message;
      return typeof msg === "string" ? `run failed: ${msg}` : "run failed";
    }
    case "run.cancelled":
      return `run cancelled (${event.payload.reason})`;
  }
}

export function mapAuditEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): AuditEventInput | null {
  if (!isAuditRunEvent(event)) return null;

  const candidate: AuditEventInput = {
    eventType: event.type,
    orgId: context.orgId,
    employeeId: context.employeeId,
    conversationId: context.conversationId,
    taskId: context.taskId,
    agentRunId: context.agentRunId,
    workflowRunId: context.workflowRunId,
    reason: reasonFor(event),
    ...(event.type === "run.completed" && {
      durationMs: event.payload.durationMs,
      finalMessageCount: event.payload.finalMessageCount,
    }),
  };

  const parsed = AuditEventInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
