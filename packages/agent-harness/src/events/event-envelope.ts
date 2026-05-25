// AgentRunEvent envelope = identity/sequencing/source metadata + discriminated
// { type, payload } from event-types.ts.
//
// We build the envelope as a `z.discriminatedUnion` whose variants each inline
// envelope fields + type literal + payload. Variants are listed once here; the
// pure-data discriminated union lives in `event-types.ts` for tests that need
// to validate payloads in isolation. This avoids brittle `.options` mapping
// that loses tuple types under `tsc --strict`.

import { z } from "zod";
import { AgentRunIdSchema, WorkflowRunIdSchema } from "../runtime/run-config.js";
import {
  ApprovalRequestedPayloadSchema,
  ApprovalResolvedPayloadSchema,
  ArtifactCompletedPayloadSchema,
  ArtifactCreatedPayloadSchema,
  ArtifactUpdatedPayloadSchema,
  InterruptCreatedPayloadSchema,
  InterruptResumedPayloadSchema,
  MessageCreatedPayloadSchema,
  MessageUpdatedPayloadSchema,
  ModelChunkPayloadSchema,
  ModelCompletedPayloadSchema,
  ModelStartedPayloadSchema,
  ProjectionEnqueuedPayloadSchema,
  ProjectionFailedPayloadSchema,
  ProjectionFlushedPayloadSchema,
  ResultRefCreatedPayloadSchema,
  ResultRefPromotedPayloadSchema,
  RunCancelledPayloadSchema,
  RunCompletedPayloadSchema,
  RunFailedPayloadSchema,
  RunStartedPayloadSchema,
  SubagentFinishedPayloadSchema,
  SubagentStartedPayloadSchema,
  TodosUpdatedPayloadSchema,
  ToolCompletedPayloadSchema,
  ToolFailedPayloadSchema,
  ToolOutputPayloadSchema,
  ToolStartedPayloadSchema,
} from "./event-types.js";

export const AgentRunEventSourceSchema = z.enum([
  "harness",
  "agent-host",
  "bridge",
  "cloud-worker",
]);

export type AgentRunEventSource = z.infer<typeof AgentRunEventSourceSchema>;

const envelopeFields = {
  eventId: z.string().min(1),
  agentRunId: AgentRunIdSchema,
  workflowRunId: WorkflowRunIdSchema.optional(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  source: AgentRunEventSourceSchema,
} as const;

function variant<TLiteral extends string, TPayload extends z.ZodTypeAny>(
  type: TLiteral,
  payload: TPayload,
) {
  return z.object({
    ...envelopeFields,
    type: z.literal(type),
    payload,
  });
}

export const AgentRunEventSchema = z.discriminatedUnion("type", [
  variant("run.started", RunStartedPayloadSchema),
  variant("run.completed", RunCompletedPayloadSchema),
  variant("run.failed", RunFailedPayloadSchema),
  variant("run.cancelled", RunCancelledPayloadSchema),
  variant("message.created", MessageCreatedPayloadSchema),
  variant("message.updated", MessageUpdatedPayloadSchema),
  variant("model.started", ModelStartedPayloadSchema),
  variant("model.chunk", ModelChunkPayloadSchema),
  variant("model.completed", ModelCompletedPayloadSchema),
  variant("tool.started", ToolStartedPayloadSchema),
  variant("tool.output", ToolOutputPayloadSchema),
  variant("tool.completed", ToolCompletedPayloadSchema),
  variant("tool.failed", ToolFailedPayloadSchema),
  variant("approval.requested", ApprovalRequestedPayloadSchema),
  variant("approval.resolved", ApprovalResolvedPayloadSchema),
  variant("interrupt.created", InterruptCreatedPayloadSchema),
  variant("interrupt.resumed", InterruptResumedPayloadSchema),
  variant("artifact.created", ArtifactCreatedPayloadSchema),
  variant("artifact.updated", ArtifactUpdatedPayloadSchema),
  variant("artifact.completed", ArtifactCompletedPayloadSchema),
  variant("result-ref.created", ResultRefCreatedPayloadSchema),
  variant("result-ref.promoted", ResultRefPromotedPayloadSchema),
  variant("projection.enqueued", ProjectionEnqueuedPayloadSchema),
  variant("projection.flushed", ProjectionFlushedPayloadSchema),
  variant("projection.failed", ProjectionFailedPayloadSchema),
  variant("subagent.started", SubagentStartedPayloadSchema),
  variant("subagent.finished", SubagentFinishedPayloadSchema),
  variant("todos.updated", TodosUpdatedPayloadSchema),
]);

export type AgentRunEvent = z.infer<typeof AgentRunEventSchema>;

// Re-export the type tag union for callers that only need the discriminator.
export type { AgentRunEventType } from "./event-types.js";
