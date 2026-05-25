// Tool call / tool error / tool result envelope schemas.
//
// `ToolErrorSchema` mirrors the structural shape of the `tool_error` variant
// of `HarnessError` (see runtime/errors.ts) but additionally constrains `code`
// to a closed enum so the Phase 04 generic execute path can route on it. A
// HarnessError `tool_error` accepts an open `code: z.string()` and is the
// canonical type for inter-layer error transport; this schema is the
// tool-boundary contract.

import { z } from "zod";

export const ToolCallSchema = z.object({
  // Bound the vendor-supplied id so an unbounded toolCallId cannot enter the
  // event ledger or downstream storage. Matches event-types.ts caps.
  toolCallId: z.string().min(1).max(256),
  toolName: z.string().min(1).max(128),
  input: z.unknown(),
});

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ToolErrorCodeSchema = z.enum([
  "not_found",
  "already_exists",
  "permission_denied",
  "validation",
  "timeout",
  "aborted",
  "external",
  "internal",
  "interrupt_required",
  "not_implemented",
]);

export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

export const ToolErrorSchema = z.object({
  kind: z.literal("tool_error"),
  code: ToolErrorCodeSchema,
  toolName: z.string().min(1),
  message: z.string(),
  cause: z.string().optional(),
});

export type ToolError = z.infer<typeof ToolErrorSchema>;

const ResultRefHandleSchema = z.object({
  refId: z.string().min(1),
});

const OkEnvelopeSchema = z.object({
  outcome: z.literal("ok"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  modelVisible: z.unknown(),
  uiVisible: z.unknown(),
  refs: z.array(ResultRefHandleSchema),
  durationMs: z.number().nonnegative(),
});

const ErrorEnvelopeSchema = z.object({
  outcome: z.literal("error"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  error: ToolErrorSchema,
  durationMs: z.number().nonnegative(),
});

export const ToolResultEnvelopeSchema = z.discriminatedUnion("outcome", [
  OkEnvelopeSchema,
  ErrorEnvelopeSchema,
]);

export type ToolResultEnvelope = z.infer<typeof ToolResultEnvelopeSchema>;
