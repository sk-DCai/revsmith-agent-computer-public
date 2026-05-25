// TimelineEvent is the in-flight wire shape between the agent-harness stream
// pipeline and consumers (UI projections, ledger writers). Persistence to
// AgentRunEvent happens at the writable-bridge boundary; a single TimelineEvent
// may produce zero or one AgentRunEvent.
//
// DP-04-d (LOCKED): closed Zod discriminated union. AI SDK `UIMessageChunk`
// is adapted via `adaptAiSdkUiChunk()` (see ai-sdk-stream.ts). Legacy
// `tool.start`/`tool.progress`/`tool.result` names are NOT supported here.
//
// Naming convention: dot.case for the `kind` discriminator. The stream-side
// names intentionally use the `tool-call.*` / `tool-output.*` prefixes; the
// event-log uses `tool.started/output/completed/failed`. The mapping table
// from TimelineEvent.kind -> AgentRunEventType lives in ai-sdk-stream.ts.

import { z } from "zod";
import { HarnessErrorSchema } from "../runtime/errors.js";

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
  // AI SDK `tool-input-delta` chunks do not carry the tool name; consumers
  // correlate by `toolCallId` to the prior `tool-call.started`. Allow empty
  // here so `adaptAiSdkUiChunk` output validates without an artificial
  // sentinel.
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
  error: HarnessErrorSchema,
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
