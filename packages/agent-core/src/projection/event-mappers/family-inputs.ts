// Phase 08 Chunk 5: per-family mapper output shapes.
//
// Each Zod schema below mirrors the SUBSET of the Convex mutation arg
// validator that the mapper actually fills in. agent-core does not import
// Convex `v.*` validators directly (the depcruise allowance is for runtime
// references via `internal.*`, not for arg shapes) — instead we re-declare
// the structural shape here and let the Convex side re-validate at the
// boundary. If a Convex mutation widens its args, this file stays valid;
// if it narrows, the Convex side will throw a `validation` error and the
// flusher will mark the item as permanently failed (no retry).
//
// CRITICAL: only fields the mapper can derive from the harness event payload
// + ProjectionContext appear here. Fields requiring runtime state (e.g.
// `runStateBlob` / `runStateVersion` on approvals) belong to a later phase
// and are NOT projected by Phase 08 mappers — see Section 9 of
// PHASE_08_WORKING.md and the Risks block in the worker report.

import { z } from "zod";
// Phase 17 #16: single zod risk source — re-derived from `@revsmith/shared`.
// Do not re-declare `z.enum(["low", ...])` for risk here.
import { RiskLevelSchema } from "../../approvals/risk-level.js";

const BoundedIdSchema = z.string().min(1).max(128);
const BoundedTextSchema = z.string().max(2000);
const ShortStringSchema = z.string().max(256);

// ---------------------------------------------------------------------------
// message_timeline
// ---------------------------------------------------------------------------

export const MessageTimelineKindSchema = z.enum([
  "chat",
  "task",
  "plan",
  "tool",
  "approval",
  "artifact",
  "schedule",
  "system",
  "delivery",
]);

const MessageTimelineRoleSchema = z.enum(["user", "assistant", "system", "tool"]);

// P2: a single part-group inside a commit-boundary batch. Mirrors the harness
// `CommitBatchPart` (one `messages` row's worth of `uiParts`). `uiParts` is the
// sanitized AI SDK `UIMessage.parts` slice; we keep it `unknown[]` so agent-core
// does not depend on the AI SDK part union, and the Convex side re-sanitizes via
// the shared helper at the boundary (contract §6 shape uniformity).
export const MessageTimelineBatchPartSchema = z
  .object({
    messageId: BoundedIdSchema,
    role: MessageTimelineRoleSchema,
    kind: MessageTimelineKindSchema,
    uiParts: z.array(z.unknown()),
    requestId: BoundedIdSchema.optional(),
  })
  .strict();

export type MessageTimelineBatchPart = z.infer<
  typeof MessageTimelineBatchPartSchema
>;

// P2: the commit-boundary batch event type carried by a `message_timeline`
// projection item. Retains the legacy per-event literals for backward
// compatibility with the existing event mapper; the P2 desktop path uses
// `"commit.batch"`, which carries the full batch (parts + bodies) so
// `writeMessageTimeline` can persist to Convex via
// `internal.messages.internalPersistBatch`, keyed by `agentRunId` + `commitSeq`.
const MessageTimelineEventTypeSchema = z.enum([
  "message.created",
  "message.updated",
  "commit.batch",
]);

export const MessageTimelineInputSchema = z
  .object({
    eventType: MessageTimelineEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema,
    messageId: BoundedIdSchema,
    role: MessageTimelineRoleSchema,
    kind: MessageTimelineKindSchema,
    // For `message.updated` the harness only carries `revision`; we surface
    // it so the Convex side can pick the right mutation if it ever splits
    // create/update writes (today both go through internalAppend with a
    // requestId-keyed dedup).
    revision: z.number().int().nonnegative().optional(),
    createdAt: z.string().datetime().optional(),
    // P2: commit-boundary batch fields. Present on the `commit.batch` event
    // type produced by the desktop commit-boundary tracker. When present, the
    // writer routes to `internalPersistBatch` instead of the no-op path.
    agentRunId: BoundedIdSchema.optional(),
    commitSeq: z.number().int().positive().optional(),
    taskId: BoundedIdSchema.optional(),
    parts: z.array(MessageTimelineBatchPartSchema).optional(),
  })
  .strict();

export type MessageTimelineInput = z.infer<typeof MessageTimelineInputSchema>;

// ---------------------------------------------------------------------------
// task_or_project
// ---------------------------------------------------------------------------

export const TaskOrProjectStatusSchema = z.enum([
  "running_active",
  "waiting_approval",
  "waiting_user_input",
  "waiting_external",
  "completed",
  "cancelled",
  "failed",
  "expired",
]);

const TaskOrProjectEventTypeSchema = z.enum([
  "run.started",
  "run.completed",
  "run.failed",
  "run.cancelled",
]);

export const TaskOrProjectInputSchema = z
  .object({
    eventType: TaskOrProjectEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    taskId: BoundedIdSchema.optional(),
    agentRunId: BoundedIdSchema.optional(),
    status: TaskOrProjectStatusSchema,
    // `durationMs` / `error.message` / `reason` flow through here for the
    // Convex mutation's optional `result`/`triggerMetadata` fields. We
    // keep them bounded and display-safe.
    durationMs: z.number().nonnegative().optional(),
    errorMessage: BoundedTextSchema.optional(),
    cancelReason: ShortStringSchema.optional(),
    finalMessageCount: z.number().int().nonnegative().optional(),
  })
  .strict();

export type TaskOrProjectInput = z.infer<typeof TaskOrProjectInputSchema>;

// ---------------------------------------------------------------------------
// artifact_metadata
// ---------------------------------------------------------------------------

export const ArtifactStatusSchema = z.enum([
  "draft",
  "streaming",
  "complete",
  "failed",
]);

const ArtifactEventTypeSchema = z.enum([
  "artifact.created",
  "artifact.updated",
  "artifact.completed",
]);

export const ArtifactMetadataInputSchema = z
  .object({
    eventType: ArtifactEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    artifactId: BoundedIdSchema,
    status: ArtifactStatusSchema,
    // The Convex `internalCreatePreview` mutation requires `type`/`kind`
    // (and optional `mediaType`, `summary`). The harness `artifact.created`
    // payload only carries `kind` + optional `preview`; the mapper fills
    // `type` from `kind` and `summary` from `preview` when present.
    kind: ShortStringSchema,
    summary: BoundedTextSchema.optional(),
    revision: z.number().int().nonnegative().optional(),
  })
  .strict();

export type ArtifactMetadataInput = z.infer<typeof ArtifactMetadataInputSchema>;

// ---------------------------------------------------------------------------
// result_ref_metadata
// ---------------------------------------------------------------------------

export const ResultRefStorageKindSchema = z.enum([
  "local_state",
  "convex_storage",
  "cloud_blob",
  "desktop_file",
]);

const ResultRefEventTypeSchema = z.enum([
  "result-ref.created",
  "result-ref.promoted",
]);

export const ResultRefMetadataInputSchema = z
  .object({
    eventType: ResultRefEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    refId: BoundedIdSchema,
    storageKind: ResultRefStorageKindSchema,
    previewBytes: z.number().int().nonnegative().optional(),
    // result-ref.promoted carries `fromKind` / `toKind`. We surface both so
    // the Convex side can record the transition; today
    // `resultRefs.internalCreateMetadata` only consumes `kind` (= `toKind`).
    fromKind: ShortStringSchema.optional(),
    toKind: ShortStringSchema.optional(),
  })
  .strict();

export type ResultRefMetadataInput = z.infer<
  typeof ResultRefMetadataInputSchema
>;

// ---------------------------------------------------------------------------
// approval_or_interrupt
// ---------------------------------------------------------------------------

export const ApprovalDecisionSchema = z.enum(["allow", "deny", "edit"]);

const InterruptKindSchema = z.enum([
  "approval",
  "user_input",
  "connection_required",
  "desktop_required",
  "external_event",
]);

const ApprovalOrInterruptEventTypeSchema = z.enum([
  "approval.requested",
  "approval.resolved",
  "interrupt.created",
  "interrupt.resumed",
]);

export const ApprovalOrInterruptInputSchema = z
  .object({
    eventType: ApprovalOrInterruptEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    // `interruptId` is the harness-side handle that ties approval.* and
    // interrupt.* events together. `approvalRef` is only present on
    // `approval.requested` (the human-readable risk/grant key from
    // `ToolDescriptor.approvalRef`).
    interruptId: BoundedIdSchema,
    approvalRef: ShortStringSchema.optional(),
    interruptKind: InterruptKindSchema.optional(),
    decision: ApprovalDecisionSchema.optional(),
    actorId: BoundedIdSchema.optional(),
    summary: BoundedTextSchema.optional(),
    hookToken: ShortStringSchema.optional(),
    // C3 (cutover): the approval-suspend commit boundary writes the approval
    // STATE to Convex IMMEDIATELY (contract §4 "Approval card / user-input
    // request: immediate"). The desktop enqueues a fully-formed
    // `approval.requested` DIRECT payload (it carries org/conversation/employee
    // on the row, not from the drain context) that maps to
    // `internal.approvals.internalRequestFromWorkflow` — which both creates the
    // pending `approvals` row and enqueues the channel card. `riskLevel` and
    // `displayArgs` are the additional fields that mutation requires beyond the
    // event-mapped (cloud) shape; both are display-safe (args already redacted
    // by the harness).
    riskLevel: RiskLevelSchema.optional(),
    displayArgs: BoundedTextSchema.optional(),
    // Desktop streamed-turn GATED-TOOL path: when `toolName` is present the
    // writer routes `approval.requested` to the public
    // `approvals:beginGatedToolRequestFromAgent` wrapper, which creates a
    // `gatedToolRequests` row (status `waiting_approval`) + a pending approval
    // — the exact shape the renderer's Approve/Deny card reads via
    // `approvals:listPendingByConversation` WITHOUT needing a task. The cloud
    // path omits `toolName` and keeps the `internalRequestFromWorkflow`
    // mapping. `actionType`/`argsHash`/`idempotencyKey` are the extra fields
    // that wrapper requires; the desktop enqueue supplies them.
    toolName: ShortStringSchema.optional(),
    actionType: ShortStringSchema.optional(),
    argsHash: ShortStringSchema.optional(),
    idempotencyKey: ShortStringSchema.optional(),
  })
  .strict();

export type ApprovalOrInterruptInput = z.infer<
  typeof ApprovalOrInterruptInputSchema
>;

// ---------------------------------------------------------------------------
// audit_event
// ---------------------------------------------------------------------------

const AuditEventTypeSchema = z.enum([
  "run.started",
  "run.completed",
  "run.failed",
  "run.cancelled",
]);

export const AuditEventInputSchema = z
  .object({
    eventType: AuditEventTypeSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    agentRunId: BoundedIdSchema,
    // `reason` is the human-readable audit reason — typically the cancel
    // reason, error message, or "run completed".
    reason: BoundedTextSchema,
    // Auxiliary numeric fields the audit row stores in `metadata`.
    durationMs: z.number().nonnegative().optional(),
    finalMessageCount: z.number().int().nonnegative().optional(),
  })
  .strict();

export type AuditEventInput = z.infer<typeof AuditEventInputSchema>;

// ---------------------------------------------------------------------------
// delivery_outbox
// ---------------------------------------------------------------------------

export const OutboxKindSchema = z.enum(["assistant_message", "approval_card"]);

const DeliveryTargetPayloadSchema = z
  .object({
    channelBindingId: BoundedIdSchema,
    senderId: BoundedIdSchema,
    format: z.enum(["text", "markdown", "card"]),
    recipientHints: z.array(ShortStringSchema).max(8).optional(),
    replyToMessageId: ShortStringSchema.optional(),
  })
  .strict();

export const DeliveryOutboxInputSchema = z
  .object({
    orgId: BoundedIdSchema,
    conversationId: BoundedIdSchema,
    kind: OutboxKindSchema,
    // `markdown` is the assistant_message body; `approvalId`/`actionToken`
    // are the approval_card payload. We carry both with the appropriate
    // optionality so Chunk 9 (channel routing) can produce either kind.
    markdown: BoundedTextSchema.optional(),
    approvalId: BoundedIdSchema.optional(),
    actionToken: ShortStringSchema.optional(),
    intent: ShortStringSchema.optional(),
    riskLevel: RiskLevelSchema.optional(),
    target: DeliveryTargetPayloadSchema.optional(),
  })
  .strict();

export type DeliveryOutboxInput = z.infer<typeof DeliveryOutboxInputSchema>;

// ---------------------------------------------------------------------------
// memory_mutation (P5 — desktop-origin memory edits)
// ---------------------------------------------------------------------------
//
// Memory gets its OWN projection family (memory-and-tasks.md "Projection
// families": do NOT overload `task_or_project`). A desktop-origin memory edit
// is written SQLite-first then projected to Convex via the outbox; the Convex
// internal memory mutation assigns the server `rev` (the P3 helper), and the
// row then syncs back DOWN into the SQLite mirror on the next delta pull.
//
// This is a DIRECT-payload family (like the promoted-task draft): the harness
// enqueues a fully-formed memory mutation payload, NOT an agent-run event to be
// mapped. The op set is the full memory lifecycle so local-first edits can do
// everything the cloud path can.

const MemoryModalitySchema = z.enum([
  "fact",
  "decision",
  "hypothesis",
  "preference",
  "question",
  "opinion",
]);

const MemoryTypeFieldSchema = z.enum([
  "fact",
  "preference",
  "procedure",
  "rule",
  "context",
]);

const MemoryWrittenBySchema = z.enum(["user", "agent"]);

export const MemoryMutationOpSchema = z.enum([
  "create",
  "update",
  "supersede",
  "pin",
  "unpin",
  "confirm",
  "delete",
]);

export type MemoryMutationOp = z.infer<typeof MemoryMutationOpSchema>;

export const MemoryMutationInputSchema = z
  .object({
    op: MemoryMutationOpSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    writtenBy: MemoryWrittenBySchema,
    // Present for every op except `create` (the row does not exist yet). The
    // value is the desktop-local memory id; the Convex mutation maps it to its
    // own `Id<"memoryItems">` (the echo reconciles on the rev-bearing pull-back).
    memoryId: BoundedIdSchema.optional(),
    // create / update / supersede payload fields.
    type: MemoryTypeFieldSchema.optional(),
    modality: MemoryModalitySchema.optional(),
    content: BoundedTextSchema.optional(),
    newContent: BoundedTextSchema.optional(),
    entity: ShortStringSchema.optional(),
    sourceConversationId: BoundedIdSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export type MemoryMutationInput = z.infer<typeof MemoryMutationInputSchema>;
