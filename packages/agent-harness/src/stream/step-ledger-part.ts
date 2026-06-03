// Canonical RevSmith step-ledger part shape — the durable, ORDERED unit the
// AI SDK `fullStream` normalizer produces and the host adapter persists into
// the Convex `agentRunStepParts` table.
//
// CANONICAL VOCABULARY (do NOT invent a parallel one): the `kind` literals here
// mirror EXACTLY the `agentRunStepParts.kind` union in the Convex durability
// spine (`packages/convex/convex/schema.ts`, W1 Lane L1):
//
//   model_delta | reasoning_delta | tool_intent | approval_requested |
//   approval_resolved | tool_output | tool_completed | tool_failed |
//   message_finalized | step_finished
//
// The harness CANNOT import the Convex schema (dependency-direction rule:
// agent-harness -> { capability-protocol, shared } only). So the shared kind
// vocabulary is restated here as the harness-side wire shape; the Convex table
// is the storage shape. They share the same literal set on purpose, and the
// host adapter maps one to the other when it writes `appendStepPart`.
//
// Each part carries its `(stepSeq, partSeq)` ordering coordinates. `partSeq`
// is monotonically increasing WITHIN a step, so multiple tool calls in a single
// AI SDK step land as distinct, correctly ordered parts — the load-bearing
// "sequence step parts inside a step; do not assume one tool call per step"
// guarantee from the durability plan's Runtime Stream Normalization section.

import { z } from "zod";

// Bounded preview length for delta/output previews. Mirrors the AI SDK overlay
// adapter (ai-sdk-stream.ts) and `PreviewStringSchema` (256) in
// capability-protocol so durable previews never exceed the event-ledger bound.
export const STEP_PART_PREVIEW_MAX_LEN = 256;

const StepPartPreviewKindSchema = z.enum(["text", "binary", "struct"]);

// Optional, bounded token-usage object the SDK reports at step finish. All
// fields optional because not every provider reports counts.
export const StepLedgerUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});

export type StepLedgerUsage = z.infer<typeof StepLedgerUsageSchema>;

// Ordering coordinates shared by every part. `stepSeq` advances on each AI SDK
// `start-step`; `partSeq` resets to 0 at each step and increases per emitted
// part within that step.
const orderingFields = {
  stepSeq: z.number().int().nonnegative(),
  partSeq: z.number().int().nonnegative(),
} as const;

const ModelDeltaPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("model_delta"),
  messageId: z.string().min(1),
  preview: z.string().max(STEP_PART_PREVIEW_MAX_LEN),
});

const ReasoningDeltaPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("reasoning_delta"),
  messageId: z.string().min(1),
  preview: z.string().max(STEP_PART_PREVIEW_MAX_LEN),
});

const ToolIntentPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("tool_intent"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  argsRedacted: z.unknown(),
  // Codex provider-executed tool calls carry `providerExecuted: true` and
  // `dynamic: true`; preserved so the host adapter can correlate provider ids.
  providerExecuted: z.boolean(),
  dynamic: z.boolean(),
});

const ApprovalRequestedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("approval_requested"),
  approvalId: z.string().min(1),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
});

const ApprovalResolvedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("approval_resolved"),
  approvalId: z.string().min(1),
  toolCallId: z.string().min(1),
  // The provider decision object is persisted opaquely (Codex returns
  // `{ decision: 'accept' | 'decline' | ... }`).
  decision: z.unknown(),
});

const ToolOutputPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("tool_output"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  previewKind: StepPartPreviewKindSchema,
  preview: z.string().max(STEP_PART_PREVIEW_MAX_LEN),
});

const ToolCompletedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("tool_completed"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
});

const ToolFailedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("tool_failed"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  code: z.string().min(1),
  message: z.string(),
});

const MessageFinalizedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("message_finalized"),
  messageId: z.string().min(1),
});

const StepFinishedPartSchema = z.object({
  ...orderingFields,
  kind: z.literal("step_finished"),
  finishReason: z.string(),
  usage: StepLedgerUsageSchema.optional(),
  // Opaque provider session/thread/turn ids + tool execution stats. Persisted
  // verbatim and read back opaquely on resume.
  providerMetadata: z.record(z.string(), z.unknown()).optional(),
});

export const StepLedgerPartSchema = z.discriminatedUnion("kind", [
  ModelDeltaPartSchema,
  ReasoningDeltaPartSchema,
  ToolIntentPartSchema,
  ApprovalRequestedPartSchema,
  ApprovalResolvedPartSchema,
  ToolOutputPartSchema,
  ToolCompletedPartSchema,
  ToolFailedPartSchema,
  MessageFinalizedPartSchema,
  StepFinishedPartSchema,
]);

export type StepLedgerPart = z.infer<typeof StepLedgerPartSchema>;

// The kind discriminator alone (idempotency keys, the `by_tool_call` natural
// key, routing). Mirrors the Convex `agentRunStepParts.kind` union exactly.
export const StepLedgerPartKindSchema = z.enum([
  "model_delta",
  "reasoning_delta",
  "tool_intent",
  "approval_requested",
  "approval_resolved",
  "tool_output",
  "tool_completed",
  "tool_failed",
  "message_finalized",
  "step_finished",
]);

export type StepLedgerPartKind = z.infer<typeof StepLedgerPartKindSchema>;
