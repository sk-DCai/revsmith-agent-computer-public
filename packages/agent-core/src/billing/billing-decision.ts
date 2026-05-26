// Phase 08 Chunk 8: billing decision returned by `beforeToolCall`.
//
// `BillingDecision` lets the meter veto a tool call (e.g. when an
// org's budget is exhausted) and surface a human-readable reason plus
// optional cost projections. The Phase 08 in-memory meter always
// returns `{allow: true}`; budget-aware meters land in Phase 09.

import { z } from "zod";

const ShortStringSchema = z.string().max(256);

export const BillingDecisionSchema = z
  .object({
    allow: z.boolean(),
    reason: ShortStringSchema.optional(),
    estimatedCostUsd: z.number().nonnegative().optional(),
    budgetRemainingUsd: z.number().optional(),
  })
  .strict();

export type BillingDecision = z.infer<typeof BillingDecisionSchema>;
