// Canonical agent-run event payload schemas, the `{ type, payload }`
// discriminated union, and the identity/sequencing envelope union.
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): re-homed DOWN from
// `@revsmith/agent-harness` (`events/event-types.ts` + `events/event-envelope.ts`)
// into the zod-only `capability-protocol` leaf so agent-core's projection
// event-mappers can import `AgentRunEvent` / `AgentRunEventSchema` WITHOUT
// pulling them through the harness bare barrel (which drags
// `better-sqlite3` / `@workflow/ai` / `neverthrow`). The harness re-exports
// every symbol below so harness-internal importers are unaffected.
//
// PURITY (LOCKED): this leaf stays zod-only. The previous
// `event-types.ts -> HarnessErrorSchema` dependency (harness `runtime/errors.ts`,
// which drags `neverthrow`-coupled `toHarnessError` + redaction) is broken here
// by typing the `error` field of `run.failed` / `projection.failed` with the
// neutral, harness-free `RunErrorSchema` (see `run-error.ts`). `RunError` is
// structurally identical to `HarnessError`, so harness producers that build
// these payloads from a `HarnessError` value still type-check.
//
// Event names are dot.case and MUST match docs/contracts/event-log-contract.md
// exactly. Note: the contract permits hyphens inside a segment (e.g.
// `result-ref.created`), which is why the literals below are not pure
// alphanumerics.
//
// DP-04-d (LOCKED): closed Zod discriminated union keyed on dot.case `type`.
// Legacy `tool.start`/`tool.progress`/`tool.result` are NOT accepted here;
// translation belongs at the Phase 08 projection edge.

import { z } from "zod";
import { CancelReasonSchema } from "./cancellation.js";
import { AgentRunIdSchema } from "./projection-family.js";
import { AgentRunConfigSchema, WorkflowRunIdSchema } from "./run-config.js";
import { RunErrorSchema } from "./run-error.js";

// --- shared sub-schemas -------------------------------------------------------

const MessageRoleSchema = z.enum(["user", "assistant", "system", "tool"]);

const ModelChunkKindSchema = z.enum(["text", "reasoning", "data"]);

const ToolOutputPreviewKindSchema = z.enum(["text", "binary", "struct"]);

const InterruptKindSchema = z.enum([
  "approval",
  "user_input",
  "connection_required",
  "desktop_required",
  "external_event",
]);

const ApprovalDecisionSchema = z.enum(["allow", "deny", "edit"]);

const ApprovalActorSchema = z.object({
  id: z.string().min(1),
});

const ResultRefStorageKindSchema = z.enum([
  "local_state",
  "convex_storage",
  "cloud_blob",
  "desktop_file",
]);

const ResultRefStorageSchema = z.object({
  kind: ResultRefStorageKindSchema,
});

// Projection-family kinds used by the projection.enqueued payload. This mirrors
// the canonical `ProjectionItemKindSchema` (projection-family.ts) MINUS the
// `memory_mutation` member — the event-log enqueue surface predates the P5
// memory family. Kept as a local literal subset to preserve byte-stable
// validation behavior (see W1b-L5 report note on the dedup decision).
const ProjectionEnqueueItemKindSchema = z.enum([
  "message_timeline",
  "approval_or_interrupt",
  "artifact_metadata",
  "result_ref_metadata",
  "task_or_project",
  "audit_event",
  "delivery_outbox",
]);

const TodoStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
  "blocked",
]);

const TodoItemSchema = z.object({
  id: z.string().min(1),
  // Cap mirrors `planning/todo.ts` TodoSchema.text so replayed events cannot
  // bypass the planning-layer guard.
  text: z.string().max(2000),
  status: TodoStatusSchema,
  blockedReason: z.string().max(500).optional(),
});

// Bounded preview text for stream chunks - longer payloads are offloaded via
// result refs. We cap defensively at 256 chars; downstream phases tune this.
const PreviewStringSchema = z.string().max(256);

function boundedJsonSize(value: unknown, maxBytes: number): boolean {
  try {
    const json = JSON.stringify(value);
    if (json === undefined) {
      return true;
    }
    return new TextEncoder().encode(json).byteLength <= maxBytes;
  } catch {
    return false;
  }
}

const DisplaySafePayloadSchema = z
  .unknown()
  .refine((value) => boundedJsonSize(value, 8192), {
    message: "display-safe payload must be JSON-serializable and <= 8192 bytes",
  });

// --- run lifecycle ------------------------------------------------------------

export const RunStartedPayloadSchema = z.object({
  config: AgentRunConfigSchema,
});

export const RunCompletedPayloadSchema = z.object({
  durationMs: z.number().nonnegative(),
  finalMessageCount: z.number().int().nonnegative(),
});

export const RunFailedPayloadSchema = z.object({
  error: RunErrorSchema,
});

export const RunCancelledPayloadSchema = z.object({
  reason: CancelReasonSchema,
});

// --- message ------------------------------------------------------------------

export const MessageCreatedPayloadSchema = z.object({
  messageId: z.string().min(1),
  role: MessageRoleSchema,
  createdAt: z.string().datetime(),
});

export const MessageUpdatedPayloadSchema = z.object({
  messageId: z.string().min(1),
  revision: z.number().int().nonnegative(),
});

// --- model --------------------------------------------------------------------

export const ModelStartedPayloadSchema = z.object({
  modelId: z.string().min(1),
  provider: z.string().min(1),
});

export const ModelChunkPayloadSchema = z.object({
  kind: ModelChunkKindSchema,
  preview: PreviewStringSchema,
});

export const ModelCompletedPayloadSchema = z.object({
  modelId: z.string().min(1),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
  finishReason: z.string().optional(),
});

// --- tool ---------------------------------------------------------------------

// Cap `toolCallId` so an unbounded vendor-supplied id cannot blow out the
// event ledger. 256 chars is generous relative to AI SDK 6 ids in practice.
const ToolCallIdSchema = z.string().min(1).max(256);

export const ToolStartedPayloadSchema = z.object({
  toolName: z.string().min(1).max(128),
  toolCallId: ToolCallIdSchema,
  argsRedacted: DisplaySafePayloadSchema,
});

export const ToolOutputPayloadSchema = z.object({
  toolCallId: ToolCallIdSchema,
  previewKind: ToolOutputPreviewKindSchema,
  preview: PreviewStringSchema,
});

export const ToolCompletedPayloadSchema = z.object({
  toolCallId: ToolCallIdSchema,
  durationMs: z.number().nonnegative(),
  // Bound resultRefIds so a hostile or buggy normalizer cannot enqueue an
  // unbounded array of refs into the event log.
  resultRefIds: z.array(z.string().min(1).max(256)).max(200),
});

export const ToolFailedPayloadSchema = z.object({
  toolCallId: ToolCallIdSchema,
  code: z.string().min(1).max(64),
  message: z.string().max(2000),
});

// --- approval -----------------------------------------------------------------

export const ApprovalRequestedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  approvalRef: z.string().min(1),
  summary: z.string().max(2000),
});

export const ApprovalResolvedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  decision: ApprovalDecisionSchema,
  actor: ApprovalActorSchema,
});

// --- interrupt ----------------------------------------------------------------

export const InterruptCreatedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  kind: InterruptKindSchema,
  hookToken: z.string().min(1),
  displaySafePayload: DisplaySafePayloadSchema,
});

export const InterruptResumedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  idempotencyKey: z.string().min(1),
});

// --- artifact -----------------------------------------------------------------

export const ArtifactCreatedPayloadSchema = z.object({
  artifactId: z.string().min(1),
  kind: z.string().min(1),
  preview: PreviewStringSchema.optional(),
});

export const ArtifactUpdatedPayloadSchema = z.object({
  artifactId: z.string().min(1),
  revision: z.number().int().nonnegative(),
});

export const ArtifactCompletedPayloadSchema = z.object({
  artifactId: z.string().min(1),
});

// --- result-ref ---------------------------------------------------------------

export const ResultRefCreatedPayloadSchema = z.object({
  refId: z.string().min(1),
  storage: ResultRefStorageSchema,
  previewBytes: z.number().int().nonnegative().optional(),
});

export const ResultRefPromotedPayloadSchema = z.object({
  refId: z.string().min(1),
  fromKind: z.string().min(1),
  toKind: z.string().min(1),
});

// --- projection ---------------------------------------------------------------

export const ProjectionEnqueuedPayloadSchema = z.object({
  itemKind: ProjectionEnqueueItemKindSchema,
  itemId: z.string().min(1),
});

export const ProjectionFlushedPayloadSchema = z.object({
  itemKind: z.string().min(1),
  itemId: z.string().min(1),
});

export const ProjectionFailedPayloadSchema = z.object({
  itemKind: z.string().min(1),
  itemId: z.string().min(1),
  error: RunErrorSchema,
});

// --- subagent -----------------------------------------------------------------

export const SubagentStartedPayloadSchema = z.object({
  parentAgentRunId: z.string().min(1),
  subagentRunId: z.string().min(1),
  instructionsPreview: PreviewStringSchema,
});

export const SubagentFinishedPayloadSchema = z.object({
  subagentRunId: z.string().min(1),
  summaryPreview: PreviewStringSchema,
  resultRefIds: z.array(z.string().min(1).max(256)).max(200),
});

// --- todos --------------------------------------------------------------------

export const TodosUpdatedPayloadSchema = z.object({
  // Cap mirrors `planning/todos-state.ts` so replayed events cannot bypass the
  // planning-layer guard (max 100 todos per state).
  todos: z.array(TodoItemSchema).max(100),
});

// --- discriminator type enum --------------------------------------------------

// Single source of truth for the `type` literal set. Used both as the
// discriminator across the union and as a standalone schema when only the type
// tag is needed (idempotency keys, routing tables, projection enqueue, etc).
export const AgentRunEventTypeSchema = z.enum([
  "run.started",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "message.created",
  "message.updated",
  "model.started",
  "model.chunk",
  "model.completed",
  "tool.started",
  "tool.output",
  "tool.completed",
  "tool.failed",
  "approval.requested",
  "approval.resolved",
  "interrupt.created",
  "interrupt.resumed",
  "artifact.created",
  "artifact.updated",
  "artifact.completed",
  "result-ref.created",
  "result-ref.promoted",
  "projection.enqueued",
  "projection.flushed",
  "projection.failed",
  "subagent.started",
  "subagent.finished",
  "todos.updated",
]);

export type AgentRunEventType = z.infer<typeof AgentRunEventTypeSchema>;

// --- discriminated union over { type, payload } -------------------------------

export const AgentRunEventDataSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run.started"), payload: RunStartedPayloadSchema }),
  z.object({ type: z.literal("run.completed"), payload: RunCompletedPayloadSchema }),
  z.object({ type: z.literal("run.failed"), payload: RunFailedPayloadSchema }),
  z.object({ type: z.literal("run.cancelled"), payload: RunCancelledPayloadSchema }),
  z.object({ type: z.literal("message.created"), payload: MessageCreatedPayloadSchema }),
  z.object({ type: z.literal("message.updated"), payload: MessageUpdatedPayloadSchema }),
  z.object({ type: z.literal("model.started"), payload: ModelStartedPayloadSchema }),
  z.object({ type: z.literal("model.chunk"), payload: ModelChunkPayloadSchema }),
  z.object({ type: z.literal("model.completed"), payload: ModelCompletedPayloadSchema }),
  z.object({ type: z.literal("tool.started"), payload: ToolStartedPayloadSchema }),
  z.object({ type: z.literal("tool.output"), payload: ToolOutputPayloadSchema }),
  z.object({ type: z.literal("tool.completed"), payload: ToolCompletedPayloadSchema }),
  z.object({ type: z.literal("tool.failed"), payload: ToolFailedPayloadSchema }),
  z.object({
    type: z.literal("approval.requested"),
    payload: ApprovalRequestedPayloadSchema,
  }),
  z.object({
    type: z.literal("approval.resolved"),
    payload: ApprovalResolvedPayloadSchema,
  }),
  z.object({
    type: z.literal("interrupt.created"),
    payload: InterruptCreatedPayloadSchema,
  }),
  z.object({
    type: z.literal("interrupt.resumed"),
    payload: InterruptResumedPayloadSchema,
  }),
  z.object({
    type: z.literal("artifact.created"),
    payload: ArtifactCreatedPayloadSchema,
  }),
  z.object({
    type: z.literal("artifact.updated"),
    payload: ArtifactUpdatedPayloadSchema,
  }),
  z.object({
    type: z.literal("artifact.completed"),
    payload: ArtifactCompletedPayloadSchema,
  }),
  z.object({
    type: z.literal("result-ref.created"),
    payload: ResultRefCreatedPayloadSchema,
  }),
  z.object({
    type: z.literal("result-ref.promoted"),
    payload: ResultRefPromotedPayloadSchema,
  }),
  z.object({
    type: z.literal("projection.enqueued"),
    payload: ProjectionEnqueuedPayloadSchema,
  }),
  z.object({
    type: z.literal("projection.flushed"),
    payload: ProjectionFlushedPayloadSchema,
  }),
  z.object({
    type: z.literal("projection.failed"),
    payload: ProjectionFailedPayloadSchema,
  }),
  z.object({
    type: z.literal("subagent.started"),
    payload: SubagentStartedPayloadSchema,
  }),
  z.object({
    type: z.literal("subagent.finished"),
    payload: SubagentFinishedPayloadSchema,
  }),
  z.object({ type: z.literal("todos.updated"), payload: TodosUpdatedPayloadSchema }),
]);

export type AgentRunEventData = z.infer<typeof AgentRunEventDataSchema>;

// --- envelope union -----------------------------------------------------------
//
// AgentRunEvent envelope = identity/sequencing/source metadata + discriminated
// { type, payload }. We build the envelope as a `z.discriminatedUnion` whose
// variants each inline envelope fields + type literal + payload. This avoids
// brittle `.options` mapping that loses tuple types under `tsc --strict`.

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
