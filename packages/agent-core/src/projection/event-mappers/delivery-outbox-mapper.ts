// Phase 08 Chunk 5: delivery_outbox event mapper.
//
// Target Convex mutation: `internal.outbox.internalEnqueue`. Accepts
// `kind: "assistant_message" | "approval_card"` + a `requestId` for dedup.
//
// In Chunk 5 the mapper consumes `message.created` outbound events and
// emits an `assistant_message` outbox input. The decision of WHICH channel
// to route to (Slack vs Telegram vs WhatsApp) is Chunk 9's job — the
// outbox row carries only the conversation; the channel bridges read it.
//
// Risks surfaced in worker report:
//   - The harness `MessageCreatedPayloadSchema` does NOT carry the
//     assistant text (`content` / `markdown`). The mapper has no body to
//     enqueue and returns `null`. Chunk 9 will replace this mapper with a
//     dedicated `routeOutboundMessage` flow that takes a full assistant
//     message draft (not just a `message.created` envelope) and produces
//     the outbox input with the correct markdown body. This file ships
//     the typed shape so Chunk 9 can plug in without changing the writer
//     interface.
//   - `approval_card` outbox enqueue happens inside Convex's
//     `enqueueApprovalCardForApproval` already (called from
//     `internalRequestFromWorkflow`); the projector does not duplicate
//     that path.

import type { AgentRunEvent } from "@revsmith/agent-harness";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type DeliveryOutboxInput,
  DeliveryOutboxInputSchema,
} from "./family-inputs.js";

type DeliveryOutboxSourceEvent = Extract<
  AgentRunEvent,
  { type: "message.created" }
>;

function isDeliveryOutboxSourceEvent(
  event: AgentRunEvent,
): event is DeliveryOutboxSourceEvent {
  return event.type === "message.created";
}

export function mapDeliveryOutboxEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): DeliveryOutboxInput | null {
  if (!isDeliveryOutboxSourceEvent(event)) return null;
  if (!context.conversationId) return null;
  // Only assistant messages flow to the outbox; user/system rows are
  // inbound or local-only.
  if (event.payload.role !== "assistant") return null;

  // Without a body we cannot enqueue. Return null and surface as a risk —
  // Chunk 9 will provide the body via a dedicated event family.
  const candidate: DeliveryOutboxInput = {
    orgId: context.orgId,
    conversationId: context.conversationId,
    kind: "assistant_message",
  };

  const parsed = DeliveryOutboxInputSchema.safeParse(candidate);
  if (!parsed.success) return null;
  // Treat the absence of `markdown` as a "skip enqueue" signal — the
  // flusher will see `null` here and not call writeDeliveryOutbox.
  if (parsed.data.markdown === undefined) return null;
  return parsed.data;
}
