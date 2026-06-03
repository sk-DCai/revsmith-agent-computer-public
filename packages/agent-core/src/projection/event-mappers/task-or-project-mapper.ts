// Phase 08 Chunk 5: task_or_project event mapper.
//
// Target Convex mutation: `internal.tasks.internalUpdateProjection` (status
// transitions only — task creation is owned by Chunk 6's task-promotion
// path, not the projector).
//
// Status mapping:
//   - run.started   → running_active
//   - run.completed → completed
//   - run.failed    → failed
//   - run.cancelled → cancelled
//
// Risks surfaced in worker report:
//   - When `context.taskId` is absent (e.g. the agent run is conversation-
//     scoped only and Chunk 6 has not yet promoted it to a task), the
//     mapper returns `null` and the queue item is dropped. The audit-event
//     mapper still records the lifecycle.

import type { AgentRunEvent } from "@revsmith/capability-protocol";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type TaskOrProjectInput,
  TaskOrProjectInputSchema,
} from "./family-inputs.js";

type TaskLifecycleEvent = Extract<
  AgentRunEvent,
  {
    type:
      | "run.started"
      | "run.completed"
      | "run.failed"
      | "run.cancelled";
  }
>;

function isTaskLifecycleEvent(
  event: AgentRunEvent,
): event is TaskLifecycleEvent {
  return (
    event.type === "run.started" ||
    event.type === "run.completed" ||
    event.type === "run.failed" ||
    event.type === "run.cancelled"
  );
}

export function mapTaskOrProjectEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): TaskOrProjectInput | null {
  if (!isTaskLifecycleEvent(event)) return null;
  if (!context.taskId) return null;

  const base = {
    orgId: context.orgId,
    employeeId: context.employeeId,
    taskId: context.taskId,
    workflowRunId: context.workflowRunId,
  } as const;

  let candidate: TaskOrProjectInput;
  switch (event.type) {
    case "run.started":
      candidate = {
        ...base,
        eventType: "run.started",
        status: "running_active",
      };
      break;
    case "run.completed":
      candidate = {
        ...base,
        eventType: "run.completed",
        status: "completed",
        durationMs: event.payload.durationMs,
        finalMessageCount: event.payload.finalMessageCount,
      };
      break;
    case "run.failed":
      candidate = {
        ...base,
        eventType: "run.failed",
        status: "failed",
        errorMessage: extractErrorMessage(event.payload.error),
      };
      break;
    case "run.cancelled":
      candidate = {
        ...base,
        eventType: "run.cancelled",
        status: "cancelled",
        cancelReason: event.payload.reason,
      };
      break;
  }

  const parsed = TaskOrProjectInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function extractErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const message = (error as Record<string, unknown>).message;
  return typeof message === "string" ? message : undefined;
}
