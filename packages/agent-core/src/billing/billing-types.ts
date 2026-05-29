// Phase 08 Chunk 8: billing input shapes (DP-08-f).
//
// These Zod schemas describe the inputs the harness emits at the
// before/after-tool-call and record-model-usage boundaries. They are
// re-validated by every `BillingMeteringPort` implementation before
// recording so misuse surfaces as a thrown error at the call site
// (matches the strict pattern used by `handlePromotionRequest`).
//
// We intentionally re-declare the small `Bounded*` helpers locally
// rather than importing them from
// `projection/event-mappers/family-inputs.ts` — that file does not
// export them. Keeping the helpers private to each consumer matches
// the existing pattern in this package.

import { z } from "zod";
// Phase 17 #16: single zod risk source. `DescriptorRiskSchema` is now an alias
// of the canonical `RiskLevelSchema` (re-derived from `@revsmith/shared`) so the
// billing descriptor risk and the shared union cannot drift.
import { RiskLevelSchema } from "../approvals/risk-level.js";

const BoundedIdSchema = z.string().min(1).max(128);
const ShortStringSchema = z.string().max(256);

const DescriptorRiskSchema = RiskLevelSchema;

// ---------------------------------------------------------------------------
// before/after tool-call billing input
// ---------------------------------------------------------------------------

export const ToolCallBillingInputSchema = z
  .object({
    runId: BoundedIdSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    // `toolName` mirrors the harness `ToolDescriptor.name` (snake_case
    // per `naming-and-style-contract.md`). We bound it as a short
    // string rather than re-validating snake_case here — that's the
    // harness's job upstream.
    toolName: ShortStringSchema.min(1),
    descriptorRisk: DescriptorRiskSchema,
    estimatedDurationMs: z.number().nonnegative().optional(),
    // `eventId` is the caller-supplied dedup key. The combination
    // `(runId, eventId)` keys idempotency; reusing a pair is a no-op.
    eventId: BoundedIdSchema,
  })
  .strict();

export type ToolCallBillingInput = z.infer<typeof ToolCallBillingInputSchema>;

// ---------------------------------------------------------------------------
// model usage input
// ---------------------------------------------------------------------------

export const ModelUsageInputSchema = z
  .object({
    runId: BoundedIdSchema,
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    providerId: ShortStringSchema.min(1),
    modelId: ShortStringSchema.min(1),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    eventId: BoundedIdSchema,
  })
  .strict();

export type ModelUsageInput = z.infer<typeof ModelUsageInputSchema>;
