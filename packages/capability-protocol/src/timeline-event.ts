// In-flight timeline event wire shape between the agent-host stream and
// renderer consumers. Keep this leaf pure zod so renderer validation does not
// import the Node-only agent-harness barrel.

import { z } from "zod";
import { RunErrorSchema } from "./run-error.js";

const ToolOutputPreviewKindSchema = z.enum(["text", "binary", "struct"]);

const TextDeltaSchema = z.object({
  kind: z.literal("text.delta"),
  messageId: z.string().min(1),
  text: z.string(),
});

const TextCompletedSchema = z.object({
  kind: z.literal("text.completed"),
  messageId: z.string().min(1),
});

const ReasoningDeltaSchema = z.object({
  kind: z.literal("reasoning.delta"),
  messageId: z.string().min(1),
  text: z.string(),
});

const ToolCallDeltaSchema = z.object({
  kind: z.literal("tool-call.delta"),
  toolCallId: z.string().min(1),
  toolName: z.string(),
  argsDelta: z.unknown(),
});

const ToolCallStartedSchema = z.object({
  kind: z.literal("tool-call.started"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  argsRedacted: z.unknown(),
});

const ToolOutputDeltaSchema = z.object({
  kind: z.literal("tool-output.delta"),
  toolCallId: z.string().min(1),
  previewKind: ToolOutputPreviewKindSchema,
  preview: z.string(),
});

const ToolOutputCompletedSchema = z.object({
  kind: z.literal("tool-output.completed"),
  toolCallId: z.string().min(1),
  resultRefIds: z.array(z.string().min(1)),
});

const ToolOutputFailedSchema = z.object({
  kind: z.literal("tool-output.failed"),
  toolCallId: z.string().min(1),
  code: z.string().min(1),
  message: z.string(),
});

const FinishSchema = z.object({
  kind: z.literal("finish"),
  reason: z.string(),
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
});

const ErrorSchema = z.object({
  kind: z.literal("error"),
  error: RunErrorSchema,
});

export const TimelineEventSchema = z.discriminatedUnion("kind", [
  TextDeltaSchema,
  TextCompletedSchema,
  ReasoningDeltaSchema,
  ToolCallDeltaSchema,
  ToolCallStartedSchema,
  ToolOutputDeltaSchema,
  ToolOutputCompletedSchema,
  ToolOutputFailedSchema,
  FinishSchema,
  ErrorSchema,
]);

export type TimelineEvent = z.infer<typeof TimelineEventSchema>;
