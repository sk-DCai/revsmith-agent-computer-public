// Phase 08 Chunk 9: sticky channel routing policy.
//
// "Sticky" = replies go to the same channel binding/sender as the inbound
// message. This is the Phase 08 default. The policy decision is purely
// structural — no Convex reads, no async work — so it can be evaluated
// synchronously inside the projection-time handler.
//
// Decision rules:
//   1. If `inboundContext` is present, mirror its binding and sender. The
//      `senderId` falls back to `employeeDefaultSenderId` if the inbound
//      didn't carry one (e.g. anonymous Slack mention), then to a generic
//      "agent" string as a last resort.
//   2. Else if `employeeDefaultChannelBindingId` is set, deliver via that
//      binding (desktop-initiated run with a configured fallback channel).
//   3. Otherwise SKIP with reason
//      `"no_inbound_context_and_no_employee_default"` — desktop-only run
//      where the user is talking to the agent locally and there's no
//      external channel to mirror to.
//
// `format` is chosen by `outboundDraft.kind`:
//   - `assistant_message` → `"markdown"` (Slack mrkdwn / web markdown)
//   - `approval_card`     → `"card"`     (structured card payload)
//
// Policy-driven format overrides (e.g. plain-text-only Telegram bot) are
// Phase 09 / Phase 13 work; this default is sufficient for Slack +
// desktop + web.
//
// Phase 09 / Phase 13: add policy-driven format overrides + per-channel
// senderId mappings.

import type {
  ChannelRoutingPolicy,
  RouteOutboundDecision,
  RouteOutboundInput,
} from "../channel-routing-policy.js";
import type {
  DeliveryFormat,
  DeliveryTarget,
} from "../delivery-target.js";

const DEFAULT_SENDER_ID = "agent";

function chooseFormat(draftKind: "assistant_message" | "approval_card"): DeliveryFormat {
  return draftKind === "approval_card" ? "card" : "markdown";
}

function buildDeliverDecision(target: DeliveryTarget): RouteOutboundDecision {
  return { kind: "deliver", target };
}

export function createStickyChannelRoutingPolicy(): ChannelRoutingPolicy {
  return {
    routeOutbound(input: RouteOutboundInput): RouteOutboundDecision {
      const format = chooseFormat(input.outboundDraft.kind);

      if (input.inboundContext) {
        const senderId =
          input.inboundContext.senderId ??
          input.employeeDefaultSenderId ??
          DEFAULT_SENDER_ID;
        const target: DeliveryTarget = {
          channelBindingId: input.inboundContext.channelBindingId,
          senderId,
          format,
          ...(input.inboundContext.originalMessageId !== undefined && {
            replyToMessageId: input.inboundContext.originalMessageId,
          }),
        };
        return buildDeliverDecision(target);
      }

      if (input.employeeDefaultChannelBindingId) {
        const senderId =
          input.employeeDefaultSenderId ?? DEFAULT_SENDER_ID;
        const target: DeliveryTarget = {
          channelBindingId: input.employeeDefaultChannelBindingId,
          senderId,
          format,
        };
        return buildDeliverDecision(target);
      }

      return {
        kind: "skip",
        reason: "no_inbound_context_and_no_employee_default",
      };
    },
  };
}
