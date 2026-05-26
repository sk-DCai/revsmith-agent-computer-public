import {
  createInMemoryProjectionQueue,
  type ProjectionFlushHandler,
  type ProjectionQueueItem,
  type ProjectionQueuePort,
} from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import type { ProjectionContext } from "../../projection/projection-writer-port.js";
import type { ChannelRoutingPolicy } from "../channel-routing-policy.js";
import { createStickyChannelRoutingPolicy } from "../policies/sticky-routing.js";
import {
  routeOutboundMessage,
  type RouteOutboundMessageEvent,
} from "../route-outbound-message.js";

const context: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  workflowRunId: "wfr-1",
};

const inboundEvent: RouteOutboundMessageEvent = {
  outboundDraft: { kind: "assistant_message", markdown: "Hello there." },
  inboundContext: {
    channelType: "slack",
    channelBindingId: "binding-slack-1",
    conversationId: "conv-1",
    originalMessageId: "1700000000.000100",
    senderId: "U123",
  },
  sourceMessageId: "msg-out-1",
  conversationId: "conv-1",
  createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
};

// Shim the neverthrow `Ok<void, HarnessError>` that the harness queue
// expects without taking a runtime dep on neverthrow (agent-core's deps
// are locked to zod + workspace packages, see DP-08-k). The queue only
// calls `.isErr()` on the handler result.
const HANDLER_OK = {
  value: undefined,
  isOk(): boolean {
    return true;
  },
  isErr(): boolean {
    return false;
  },
} as unknown as Awaited<ReturnType<ProjectionFlushHandler>>;

async function drainQueue(
  queue: ProjectionQueuePort,
): Promise<ProjectionQueueItem[]> {
  const collected: ProjectionQueueItem[] = [];
  const handler: ProjectionFlushHandler = async (batch) => {
    for (const item of batch) {
      collected.push(item);
    }
    return HANDLER_OK;
  };
  await queue.flush(handler, { maxBatch: 100 });
  return collected;
}

describe("routeOutboundMessage", () => {
  it("enqueues a delivery_outbox item and returns delivered outcome on inbound-driven route", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();

    const result = await routeOutboundMessage({
      event: inboundEvent,
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("delivered");
    if (result.value.outcome !== "delivered") return;
    expect(result.value.target.channelBindingId).toBe("binding-slack-1");
    expect(result.value.target.senderId).toBe("U123");
    expect(result.value.target.format).toBe("markdown");
    expect(result.value.target.replyToMessageId).toBe("1700000000.000100");
    expect(result.value.idempotencyKey.startsWith("run-1:")).toBe(true);
    expect(result.value.idempotencyKey.endsWith(":delivery_outbox")).toBe(true);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.itemKind).toBe("delivery_outbox");
    expect(item.agentRunId).toBe("run-1");
    expect(item.idempotencyKey).toBe(result.value.idempotencyKey);
    expect(item.payload).toMatchObject({
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "assistant_message",
      markdown: "Hello there.",
      target: {
        channelBindingId: "binding-slack-1",
        senderId: "U123",
        format: "markdown",
        replyToMessageId: "1700000000.000100",
      },
    });
  });

  it("returns skipped when no inbound and no employee default", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();

    const event: RouteOutboundMessageEvent = {
      outboundDraft: { kind: "assistant_message", markdown: "x" },
      sourceMessageId: "msg-out-2",
      conversationId: "conv-1",
      createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
    };

    const result = await routeOutboundMessage({
      event,
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("skipped");
    if (result.value.outcome !== "skipped") return;
    expect(result.value.reason).toBe(
      "no_inbound_context_and_no_employee_default",
    );

    const items = await drainQueue(queue);
    expect(items).toHaveLength(0);
  });

  it("uses employee default binding when no inbound context", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();

    const event: RouteOutboundMessageEvent = {
      outboundDraft: { kind: "assistant_message", markdown: "y" },
      employeeDefaultChannelBindingId: "binding-default",
      employeeDefaultSenderId: "agent-emp-1",
      sourceMessageId: "msg-out-3",
      conversationId: "conv-1",
      createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
    };

    const result = await routeOutboundMessage({
      event,
      policy,
      queue,
      context,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (result.value.outcome !== "delivered") return;
    expect(result.value.target.channelBindingId).toBe("binding-default");
    expect(result.value.target.senderId).toBe("agent-emp-1");

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
  });

  it("is idempotent: re-routing same outbound yields the same key", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();

    const first = await routeOutboundMessage({
      event: inboundEvent,
      policy,
      queue,
      context,
    });
    const second = await routeOutboundMessage({
      event: inboundEvent,
      policy,
      queue,
      context,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "delivered" ||
      second.value.outcome !== "delivered"
    )
      return;
    expect(first.value.idempotencyKey).toBe(second.value.idempotencyKey);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
  });

  it("rejects malformed event with validation error", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();
    const result = await routeOutboundMessage({
      event: { not: "an event" },
      policy,
      queue,
      context,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("rejects when inboundContext.conversationId mismatches event.conversationId", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();
    const result = await routeOutboundMessage({
      event: { ...inboundEvent, conversationId: "conv-OTHER" },
      policy,
      queue,
      context,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("surfaces internal error when policy throws", async () => {
    const queue = createInMemoryProjectionQueue();
    const explodingPolicy: ChannelRoutingPolicy = {
      routeOutbound() {
        throw new Error("policy boom");
      },
    };
    const result = await routeOutboundMessage({
      event: inboundEvent,
      policy: explodingPolicy,
      queue,
      context,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("internal");
    expect(result.error.message).toContain("policy boom");
  });

  it("uses idFactory when provided", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();
    let calls = 0;
    const idFactory = () => {
      calls += 1;
      return `custom-outbound-${calls}`;
    };
    const result = await routeOutboundMessage({
      event: inboundEvent,
      policy,
      queue,
      context,
      idFactory,
    });
    expect(result.ok).toBe(true);
    expect(calls).toBe(1);
    const items = await drainQueue(queue);
    expect(items[0]?.itemId).toBe("custom-outbound-1");
  });

  it("propagates approval_card payload fields to delivery_outbox", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();
    const event: RouteOutboundMessageEvent = {
      outboundDraft: {
        kind: "approval_card",
        approvalId: "approval-1",
        actionToken: "token-1",
        intent: "send_email",
        riskLevel: "high",
      },
      inboundContext: {
        channelType: "slack",
        channelBindingId: "b",
        conversationId: "conv-1",
      },
      sourceMessageId: "msg-out-card",
      conversationId: "conv-1",
      createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
    };
    const result = await routeOutboundMessage({
      event,
      policy,
      queue,
      context,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (result.value.outcome !== "delivered") return;
    expect(result.value.target.format).toBe("card");

    const items = await drainQueue(queue);
    expect(items[0]?.payload).toMatchObject({
      kind: "approval_card",
      approvalId: "approval-1",
      actionToken: "token-1",
      intent: "send_email",
      riskLevel: "high",
      target: {
        channelBindingId: "b",
        senderId: "agent",
        format: "card",
      },
    });
  });

  it("derives different keys when channel binding differs", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createStickyChannelRoutingPolicy();
    const eventA = inboundEvent;
    const eventB: RouteOutboundMessageEvent = {
      ...inboundEvent,
      inboundContext: {
        ...inboundEvent.inboundContext!,
        channelBindingId: "binding-slack-2",
      },
    };
    const a = await routeOutboundMessage({
      event: eventA,
      policy,
      queue,
      context,
    });
    const b = await routeOutboundMessage({
      event: eventB,
      policy,
      queue,
      context,
    });
    if (!a.ok || !b.ok) throw new Error("both should succeed");
    if (a.value.outcome !== "delivered" || b.value.outcome !== "delivered")
      return;
    expect(a.value.idempotencyKey).not.toBe(b.value.idempotencyKey);
  });
});
