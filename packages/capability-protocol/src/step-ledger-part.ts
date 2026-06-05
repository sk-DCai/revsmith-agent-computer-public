// Canonical RevSmith step-ledger part wire shape.
//
// This lives in capability-protocol because both Node hosts and browser
// renderers consume it. Keep it pure zod: importing the agent-harness barrel or
// host-runtime subpath from a renderer can pull Node-only dependencies into the
// browser bundle.

import { z } from "zod";

export const STEP_PART_PREVIEW_MAX_LEN = 256;

const StepPartPreviewKindSchema = z.enum(["text", "binary", "struct"]);

export const StepLedgerUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});

export type StepLedgerUsage = z.infer<typeof StepLedgerUsageSchema>;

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
