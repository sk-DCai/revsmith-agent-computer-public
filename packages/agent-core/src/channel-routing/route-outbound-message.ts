// Phase 08 Chunk 9: route-outbound-message handler.
//
// `routeOutboundMessage` is the projection-time entry point that:
//   - validates the incoming event via Zod (boundary parse),
//   - cross-checks the event candidate's resolved conversationId against
//     the projection context (orgId/employeeId/agentRunId come straight
//     from `ProjectionContext`; the event itself does not carry them),
//   - runs the supplied `ChannelRoutingPolicy`,
//   - on `skip`, returns `outcome: "skipped"` with the reason (no enqueue),
//   - on `deliver`, builds a `delivery_outbox` projection-queue item whose
//     payload mirrors `DeliveryOutboxInputSchema` from family-inputs.
//     `seq` is a 32-bit FNV-1a hash of
//     `outbound:${agentRunId}:${sourceMessageId}:${target.channelBindingId}`
//     so re-routing the same outbound message produces the same dedup key.
//
// The Convex `outbox.enqueue` mutation is the eventual destination — Phase
// 15 wires Chat-SDK adapters to consume `delivery_outbox` items and send.
// This handler only enqueues.
//
// Phase 15: Chat SDK adapters consume delivery_outbox and send.

import type {
  ProjectionItemKind,
  ProjectionQueueItem,
  ProjectionQueuePort,
} from "@revsmith/agent-harness";
import { z } from "zod";
import { err, ok, type Result } from "../memory/write/result.js";
import {
  DeliveryOutboxInputSchema,
  type DeliveryOutboxInput,
} from "../projection/event-mappers/family-inputs.js";
import type { ProjectionError } from "../projection/projection-error.js";
import {
  buildIdempotencyKey,
  type IdempotencyKey,
  type ProjectionContext,
} from "../projection/projection-writer-port.js";
import { fnv1a32 } from "../shared/fnv1a32.js";
import { extractHarnessQueueError } from "../shared/harness-error.js";
import {
  RouteOutboundInputSchema,
  type ChannelRoutingPolicy,
  type RouteOutboundInput,
} from "./channel-routing-policy.js";
import type { DeliveryTarget } from "./delivery-target.js";

const DELIVERY_OUTBOX_KIND: ProjectionItemKind = "delivery_outbox";

const BoundedIdSchema = z.string().min(1).max(128);

// The event-side schema. `outboundDraft`, `inboundContext`,
// `employeeDefaultChannelBindingId`, and `employeeDefaultSenderId` all flow
// straight into the policy via `RouteOutboundInputSchema`. The handler
// additionally requires `sourceMessageId` (for the dedup hash) and a
// fallback `conversationId` (used when no inbound context is present).
// `createdAt` is the harness event-time epoch, used for `enqueuedAt`.
export const RouteOutboundMessageEventSchema = RouteOutboundInputSchema.extend({
  sourceMessageId: BoundedIdSchema,
  conversationId: BoundedIdSchema,
  createdAt: z.number().int().nonnegative(),
}).strict();

export type RouteOutboundMessageEvent = z.infer<
  typeof RouteOutboundMessageEventSchema
>;

/** Outcome reported back to the caller. */
export type RouteOutboundOutcome =
  | {
      readonly outcome: "delivered";
      readonly target: DeliveryTarget;
      readonly idempotencyKey: IdempotencyKey;
    }
  | {
      readonly outcome: "skipped";
      readonly reason: string;
    };

export interface HandleRouteOutboundOptions {
  readonly event: unknown;
  readonly policy: ChannelRoutingPolicy;
  readonly queue: ProjectionQueuePort;
  readonly context: ProjectionContext;
  /**
   * Test seam for `itemId` generation; defaults to a
   * `(agentRunId, seq, kind)`-derived stable id so a second call with the
   * same inputs produces the same item id (FIFO dedup at the queue layer).
   */
  readonly idFactory?: () => string;
}

function deriveSeq(
  agentRunId: string,
  sourceMessageId: string,
  channelBindingId: string,
): number {
  return fnv1a32(
    `outbound:${agentRunId}:${sourceMessageId}:${channelBindingId}`,
  );
}

function defaultIdFactory(
  agentRunId: string,
  seq: number,
  kind: ProjectionItemKind,
): string {
  return `outbound-${agentRunId}-${seq}-${kind}`;
}

function buildPolicyInput(
  event: RouteOutboundMessageEvent,
): RouteOutboundInput {
  // Strip handler-only fields so the policy sees the locked
  // `RouteOutboundInputSchema` shape only.
  return {
    outboundDraft: event.outboundDraft,
    ...(event.inboundContext !== undefined && {
      inboundContext: event.inboundContext,
    }),
    ...(event.employeeDefaultChannelBindingId !== undefined && {
      employeeDefaultChannelBindingId: event.employeeDefaultChannelBindingId,
    }),
    ...(event.employeeDefaultSenderId !== undefined && {
      employeeDefaultSenderId: event.employeeDefaultSenderId,
    }),
  };
}

function buildOutboxPayload(
  event: RouteOutboundMessageEvent,
  context: ProjectionContext,
  target: DeliveryTarget,
): DeliveryOutboxInput {
  // `conversationId` resolution: prefer the inbound context (so replies
  // land on the conversation the user was in), fall back to the event's
  // explicit `conversationId` field. This mirrors the source-of-truth
  // ordering used by the rest of the projection pipeline.
  const conversationId =
    event.inboundContext?.conversationId ?? event.conversationId;
  const draft = event.outboundDraft;
  return DeliveryOutboxInputSchema.parse({
    orgId: context.orgId,
    conversationId,
    kind: draft.kind,
    ...(draft.markdown !== undefined && { markdown: draft.markdown }),
    ...(draft.approvalId !== undefined && { approvalId: draft.approvalId }),
    ...(draft.actionToken !== undefined && { actionToken: draft.actionToken }),
    ...(draft.intent !== undefined && { intent: draft.intent }),
    ...(draft.riskLevel !== undefined && { riskLevel: draft.riskLevel }),
    target,
  });
}

/**
 * Validate, route, and (on deliver) enqueue. Returns a typed
 * `Result<RouteOutboundOutcome, ProjectionError>`. Validation failures are
 * surfaced as `kind: "validation"` ProjectionErrors with no retry.
 */
export async function routeOutboundMessage(
  options: HandleRouteOutboundOptions,
): Promise<Result<RouteOutboundOutcome, ProjectionError>> {
  const eventParsed = RouteOutboundMessageEventSchema.safeParse(options.event);
  if (!eventParsed.success) {
    const first = eventParsed.error.issues[0];
    return err({
      kind: "validation",
      message: first
        ? `invalid route-outbound event: ${first.message}`
        : "invalid route-outbound event",
      field: first ? first.path.map(String).join(".") : undefined,
    });
  }
  const event = eventParsed.data;

  // Cross-check that the inbound conversation (if any) matches the
  // explicit `conversationId` field. A mismatch typically indicates a
  // wiring bug upstream — fail with a `validation` error so the caller can
  // fix it without retrying.
  if (
    event.inboundContext !== undefined &&
    event.inboundContext.conversationId !== event.conversationId
  ) {
    return err({
      kind: "validation",
      message:
        "inboundContext.conversationId does not match event.conversationId",
    });
  }

  let decision;
  try {
    decision = options.policy.routeOutbound(buildPolicyInput(event));
  } catch (caught: unknown) {
    return err({
      kind: "internal",
      message:
        caught instanceof Error
          ? `policy threw: ${caught.message}`
          : "policy threw unknown error",
    });
  }

  if (decision.kind === "skip") {
    return ok({ outcome: "skipped", reason: decision.reason });
  }

  const target = decision.target;

  let payload: DeliveryOutboxInput;
  try {
    payload = buildOutboxPayload(event, options.context, target);
  } catch (caught: unknown) {
    return err({
      kind: "validation",
      message:
        caught instanceof Error
          ? `delivery payload invalid: ${caught.message}`
          : "delivery payload invalid",
    });
  }

  const seq = deriveSeq(
    options.context.agentRunId,
    event.sourceMessageId,
    target.channelBindingId,
  );
  const idempotencyKey = buildIdempotencyKey({
    agentRunId: options.context.agentRunId,
    seq,
    itemKind: DELIVERY_OUTBOX_KIND,
  });
  if (idempotencyKey === null) {
    return err({
      kind: "validation",
      message: "cannot build idempotency key for delivery_outbox",
    });
  }

  const itemId = (options.idFactory ?? (() =>
    defaultIdFactory(options.context.agentRunId, seq, DELIVERY_OUTBOX_KIND)))();

  const item: ProjectionQueueItem = {
    itemId,
    itemKind: DELIVERY_OUTBOX_KIND,
    // The harness brands `agentRunId`. We treat the runtime string as
    // opaque here (see `task-promotion/promotion-handler.ts` for the same
    // pattern). The in-memory queue's enqueue re-parses via
    // `AgentRunIdSchema`, so the runtime string is validated either way.
    agentRunId: options.context.agentRunId as ProjectionQueueItem["agentRunId"],
    seq,
    idempotencyKey,
    payload,
    enqueuedAt: new Date(event.createdAt).toISOString(),
  };

  const enqueueResult = await options.queue.enqueue(item);
  if (enqueueResult.isErr()) {
    return err(
      extractHarnessQueueError(
        enqueueResult.error,
        "queue rejected delivery_outbox item",
      ),
    );
  }

  return ok({ outcome: "delivered", target, idempotencyKey });
}
