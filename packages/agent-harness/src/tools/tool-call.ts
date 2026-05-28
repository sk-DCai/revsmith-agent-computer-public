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
  "connection_required",
  "not_implemented",
]);

export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

/**
 * Composio connection-required discriminator. Phase 12 / Chunk 5 adds
 * this typed extension so the wrapped Composio adapter and the
 * multi-execute decomposer can surface `connection_required` decisions
 * without overloading the existing `interrupt_required` code with a
 * JSON-prefixed `cause` string. The field is optional and additive —
 * adapters that don't emit `code: "connection_required"` MUST NOT set
 * it; consumers MUST treat `undefined` as "no connection metadata".
 */
export const ToolErrorConnectionSchema = z
  .object({
    appSlug: z.string().min(1).max(64),
    requiredScopes: z.array(z.string().min(1).max(128)).max(64),
    existingConnectionId: z.string().min(1).max(128).optional(),
  })
  .strict();

export type ToolErrorConnection = z.infer<typeof ToolErrorConnectionSchema>;

export const ToolErrorSchema = z
  .object({
    kind: z.literal("tool_error"),
    code: ToolErrorCodeSchema,
    toolName: z.string().min(1),
    message: z.string(),
    // PR-29 review CODE-MED-5: cap the JSON-encoded cause string at 4096
    // chars so a downstream consumer (projection rows, model context,
    // audit) cannot receive an unbounded blob. Adapters that synthesize
    // structured causes (the Composio wrapped-call / multi-execute
    // decomposer) self-truncate at the same cap; this enforces the
    // boundary as a schema invariant.
    cause: z.string().max(4096).optional(),
    // Optional retryability hint. When set, the runtime/orchestrator MAY
    // retry this tool call without further model interaction. Phase 12
    // (Composio wrapped-call, R6) sets `retryable: true` on rate-limit
    // (HTTP 429) and 5xx vendor failures; auth failures (401/403) and
    // most other vendor errors set `retryable: false`. Adapters that
    // don't carry classification can omit the field; consumers MUST
    // treat `undefined` as the conservative `false`.
    retryable: z.boolean().optional(),
    // Optional `connection_required` discriminator. Set ONLY when
    // `code === "connection_required"`; carries the appSlug and required
    // scopes the UI needs to render a "connect" or "reconnect" affordance.
    connection: ToolErrorConnectionSchema.optional(),
  })
  // PR-29 review CODE-MED-4: enforce the docblock-stated invariant
  // "`connection` is set ONLY when `code === connection_required`" at
  // the schema level. Without this, an adapter that mistakenly emits
  // `{ code: "external", connection: {...} }` parses cleanly and the
  // UI renders a connect card for a vendor failure.
  .superRefine((value, ctx) => {
    if (
      value.connection !== undefined &&
      value.code !== "connection_required"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["connection"],
        message:
          "ToolError.connection may only be set when code === 'connection_required'",
      });
    }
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
