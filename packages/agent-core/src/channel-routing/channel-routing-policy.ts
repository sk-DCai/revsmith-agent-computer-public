// Phase 08 Chunk 9: channel routing policy port + decision shapes.
//
// DP-08-g (LOCKED): channel routing runs at message-creation projection
// time. `routeOutboundMessage` (in `route-outbound-message.ts`) consumes a
// harness `message.created` event, applies a `ChannelRoutingPolicy`, and on
// `deliver` produces a `delivery_outbox` projection-queue item.
//
// The `outboundDraft` shape mirrors `DeliveryOutboxInputSchema` from
// `projection/event-mappers/family-inputs.ts` MINUS `orgId` and
// `conversationId` (those flow from the `ProjectionContext` /
// `InboundChannelContext` at handler time — see `route-outbound-message.ts`).
//
// `RouteOutboundDecisionSchema` is a discriminated union by `kind` so call
// sites narrow with a single switch:
//   - `{kind: "deliver", target}` → enqueue `delivery_outbox` keyed by
//     `(agentRunId, derivedSeq, "delivery_outbox")`.
//   - `{kind: "skip", reason}`    → no enqueue; outcome reports
//     `outcome: "skipped"` with the reason string.

import { z } from "zod";
// Phase 17 #16: single zod risk source — re-derived from `@revsmith/shared`
// and pinned to it. Do not re-declare `z.enum(["low", ...])` here.
import { RiskLevelSchema } from "../approvals/risk-level.js";
import {
  OutboxKindSchema,
} from "../projection/event-mappers/family-inputs.js";
import {
  DeliveryTargetSchema,
  type DeliveryTarget,
} from "./delivery-target.js";
import {
  InboundChannelContextSchema,
  type InboundChannelContext,
} from "./inbound-channel-context.js";

const BoundedIdSchema = z.string().min(1).max(128);
const BoundedTextSchema = z.string().max(2000);
const ShortStringSchema = z.string().min(1).max(256);
const SkipReasonSchema = z.string().min(1).max(256);

// Mirrors `DeliveryOutboxInputSchema` minus `orgId`/`conversationId`. A
// custom strict object (rather than a Zod `pick`/`omit`) keeps this file
// self-documenting and avoids coupling the policy input to the exact set of
// fields the projection mapper writes.
export const OutboundMessageDraftSchema = z
  .object({
    kind: OutboxKindSchema,
    markdown: BoundedTextSchema.optional(),
    approvalId: BoundedIdSchema.optional(),
    actionToken: ShortStringSchema.optional(),
    intent: ShortStringSchema.optional(),
    riskLevel: RiskLevelSchema.optional(),
  })
  .strict();

export type OutboundMessageDraft = z.infer<typeof OutboundMessageDraftSchema>;

export const RouteOutboundInputSchema = z
  .object({
    outboundDraft: OutboundMessageDraftSchema,
    inboundContext: InboundChannelContextSchema.optional(),
    employeeDefaultChannelBindingId: BoundedIdSchema.optional(),
    employeeDefaultSenderId: BoundedIdSchema.optional(),
  })
  .strict();

export type RouteOutboundInput = z.infer<typeof RouteOutboundInputSchema>;

const DeliverDecisionSchema = z
  .object({
    kind: z.literal("deliver"),
    target: DeliveryTargetSchema,
  })
  .strict();

const SkipDecisionSchema = z
  .object({
    kind: z.literal("skip"),
    reason: SkipReasonSchema,
  })
  .strict();

export const RouteOutboundDecisionSchema = z.discriminatedUnion("kind", [
  DeliverDecisionSchema,
  SkipDecisionSchema,
]);

export type RouteOutboundDecision = z.infer<typeof RouteOutboundDecisionSchema>;

export interface ChannelRoutingPolicy {
  routeOutbound(input: RouteOutboundInput): RouteOutboundDecision;
}

// Re-export the structural types for callers that consume the policy.
export type { DeliveryTarget, InboundChannelContext };
