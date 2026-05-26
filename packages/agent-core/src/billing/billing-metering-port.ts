// Phase 08 Chunk 8: billing/metering port (DP-08-f).
//
// `BillingMeteringPort` is the typed contract every billing
// implementation must satisfy. The harness (and Phase 08 hooks
// installed atop it) calls these methods around tool execution and
// model invocation. All three methods MUST be idempotent on
// `(runId, eventId)`: a duplicate call with the same pair is a no-op
// and must NOT double-count.
//
// Phase 08 ships only the in-memory test impl
// (`createInMemoryBillingMeter`); Phase 09 wires the Convex
// billing/credits-backed meter.

import { z } from "zod";
import {
  ToolCallBillingInputSchema,
  type ToolCallBillingInput,
  type ModelUsageInput,
} from "./billing-types.js";
import type { BillingDecision } from "./billing-decision.js";

// `afterToolCall` extends the `before` payload with the realised
// duration and success flag so the meter can record fail/succeed
// counts and total wall-time. We re-derive the schema by extending
// the strict `ToolCallBillingInputSchema` and re-applying `.strict()`
// to keep the object shape closed at the boundary.
export const AfterToolCallInputSchema = ToolCallBillingInputSchema.extend({
  actualDurationMs: z.number().nonnegative(),
  success: z.boolean(),
}).strict();

export type AfterToolCallInput = z.infer<typeof AfterToolCallInputSchema>;

export interface BillingMeteringPort {
  /**
   * Called immediately before a tool executes. Returns an `allow`
   * decision plus optional cost projection / budget headroom. The
   * Phase 08 in-memory meter always allows; budget-aware meters can
   * deny here.
   *
   * Idempotent on `(runId, eventId)`.
   */
  beforeToolCall(input: ToolCallBillingInput): Promise<BillingDecision>;

  /**
   * Called once a tool execution settles, regardless of outcome.
   * Records duration + success/failure counters.
   *
   * Idempotent on `(runId, eventId)`.
   */
  afterToolCall(input: AfterToolCallInput): Promise<void>;

  /**
   * Called after a model invocation settles. Records token + duration
   * accumulators per `(orgId, providerId, modelId)`.
   *
   * Idempotent on `(runId, eventId)`.
   */
  recordModelUsage(input: ModelUsageInput): Promise<void>;
}
