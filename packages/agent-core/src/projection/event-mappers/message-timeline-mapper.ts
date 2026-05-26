// Phase 08 Chunk 5: message_timeline event mapper.
//
// Target Convex mutation: `internal.messages.internalAppend` /
// `internal.messages.internalPersistFromUiMessages`. Both accept
// `requestId` for dedup; we thread the `IdempotencyKey` there at the writer
// level. This mapper only validates the inbound harness event payload and
// derives the projection-writer input shape — it does NOT call Convex.
//
// Risks surfaced in worker report:
//   - The harness `MessageCreatedPayloadSchema` does NOT carry the message
//     `content` / `parts`. Convex `internalAppend` REQUIRES non-empty
//     `content`. This mapper cannot project the body and returns `null` —
//     a separate enqueuer must include the full body (Chunk 9 channel
//     routing path, or apps/web legacy projector during the cutover). The
//     mapper is still useful for `message.created`/`message.updated`
//     timeline anchors that downstream Convex code may already populate
//     from another path; it returns `null` to keep the queue moving until
//     a body-bearing event family exists.

import type { AgentRunEvent } from "@revsmith/agent-harness";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type MessageTimelineInput,
  MessageTimelineInputSchema,
} from "./family-inputs.js";

type MessageTimelineEvent = Extract<
  AgentRunEvent,
  { type: "message.created" | "message.updated" }
>;

function isMessageTimelineEvent(
  event: AgentRunEvent,
): event is MessageTimelineEvent {
  return event.type === "message.created" || event.type === "message.updated";
}

/**
 * Map `message.created` / `message.updated` harness events to the
 * `MessageTimelineInput` shape consumed by `ConvexProjectionWriter`.
 *
 * Returns `null` when:
 *   - the event type is not in the message-timeline family
 *   - the context does not carry a `conversationId` (the message row
 *     requires it on insert and on update lookup)
 *   - the harness payload is missing fields the projection needs and the
 *     mapper has no safe fallback
 */
export function mapMessageTimelineEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): MessageTimelineInput | null {
  if (!isMessageTimelineEvent(event)) return null;
  if (!context.conversationId) return null;

  if (event.type === "message.created") {
    const candidate: MessageTimelineInput = {
      eventType: "message.created",
      orgId: context.orgId,
      employeeId: context.employeeId,
      conversationId: context.conversationId,
      messageId: event.payload.messageId,
      role: event.payload.role,
      // `kind` is not carried on the harness payload. The Convex schema
      // requires one of nine literals; "chat" is the canonical default
      // (matches `messages.internalAppend`'s `args.kind ?? "chat"`).
      kind: "chat",
      createdAt: event.payload.createdAt,
    };
    const parsed = MessageTimelineInputSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }

  // message.updated
  const candidate: MessageTimelineInput = {
    eventType: "message.updated",
    orgId: context.orgId,
    employeeId: context.employeeId,
    conversationId: context.conversationId,
    messageId: event.payload.messageId,
    // Update events don't carry role / kind in the harness payload. The
    // Convex `messages.update` mutation only patches content/metadata —
    // role / kind are not editable post-insert — so we default them here
    // to satisfy the Input shape's discriminated union without persisting
    // them on the Convex side.
    role: "assistant",
    kind: "chat",
    revision: event.payload.revision,
  };
  const parsed = MessageTimelineInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
