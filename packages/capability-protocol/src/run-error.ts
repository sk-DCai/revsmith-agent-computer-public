// Neutral run-error schema (pure zod, zero runtime deps).
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): minted in the zod-only
// `capability-protocol` leaf to break the `event-types.ts -> HarnessErrorSchema`
// dependency that previously blocked moving the `AgentRunEvent` union down here.
//
// This is the harness-FREE representation of a run error carried by the
// `run.failed` / `projection.failed` event payloads. The downstream consumers
// (agent-core's `audit-event-mapper` + `task-or-project-mapper`) read ONLY
// `error.kind` (a string tag) and `error.message` (a string) off this object,
// so a neutral shape is sufficient for the event surface.
//
// PURITY (LOCKED): this leaf stays zod-only. We do NOT import the harness
// `HarnessErrorSchema` (which drags `neverthrow`-coupled `toHarnessError` +
// redaction), nor any harness runtime concern. We mirror HarnessError's
// `discriminatedUnion("kind", ...)` variant STRUCTURE here independently so
// that:
//   1. every real `HarnessError` value the harness emits at runtime still
//      round-trips through `AgentRunEventSchema.safeParse(...)` unchanged; and
//   2. the existing accept/reject behavior is byte-stable — an unknown `kind`
//      (e.g. "nope" / "??") is still rejected, exactly as `HarnessErrorSchema`
//      rejected it before the move.
//
// The harness `runtime/errors.ts` keeps `HarnessError` + `toHarnessError` +
// `sanitizeErrorMessage` (its constructor/redaction surface) and `HarnessError`
// remains structurally assignable to `RunError` (same variant shapes), so the
// harness producers that build `run.failed` payloads from a `HarnessError`
// continue to type-check against the moved `RunFailedPayloadSchema`.

import { z } from "zod";

const RunVendorErrorSchema = z.object({
  kind: z.literal("vendor_error"),
  vendor: z.enum(["workflow", "workflow_ai", "ai_sdk"]),
  message: z.string(),
  cause: z.string().optional(),
});

const RunValidationErrorSchema = z.object({
  kind: z.literal("validation_error"),
  path: z.array(z.union([z.string(), z.number()])).readonly(),
  message: z.string(),
});

const RunCancelledErrorSchema = z.object({
  kind: z.literal("cancelled"),
  reason: z.string(),
});

const RunInterruptRequiredSchema = z.object({
  kind: z.literal("interrupt_required"),
  hookKind: z.enum([
    "approval",
    "user_input",
    "connection_required",
    "desktop_required",
    "external_event",
  ]),
  hookToken: z.string(),
});

const RunToolErrorSchema = z.object({
  kind: z.literal("tool_error"),
  toolName: z.string(),
  code: z.string(),
  message: z.string(),
});

const RunProgrammerErrorSchema = z.object({
  kind: z.literal("programmer_error"),
  message: z.string(),
  stack: z.string().optional(),
});

// Neutral, harness-free run-error. Structurally identical to the harness
// `HarnessErrorSchema` so existing `run.failed` / `projection.failed` fixtures
// and live producer values validate unchanged — but defined here with no
// harness/neverthrow coupling so the `capability-protocol` leaf stays pure.
export const RunErrorSchema = z.discriminatedUnion("kind", [
  RunVendorErrorSchema,
  RunValidationErrorSchema,
  RunCancelledErrorSchema,
  RunInterruptRequiredSchema,
  RunToolErrorSchema,
  RunProgrammerErrorSchema,
]);

export type RunError = z.infer<typeof RunErrorSchema>;
