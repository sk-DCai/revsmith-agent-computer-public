import { describe, expect, it } from "vitest";
import { createStickyChannelRoutingPolicy } from "../policies/sticky-routing.js";
import type { RouteOutboundInput } from "../channel-routing-policy.js";

describe("createStickyChannelRoutingPolicy", () => {
  it("mirrors inbound binding/sender and replies via replyToMessageId for assistant_message", () => {
    const policy = createStickyChannelRoutingPolicy();
    const input: RouteOutboundInput = {
      outboundDraft: { kind: "assistant_message", markdown: "hi" },
      inboundContext: {
        channelType: "slack",
        channelBindingId: "binding-slack-1",
        conversationId: "conv-1",
        originalMessageId: "1700000000.000100",
        senderId: "U123",
      },
    };
    const decision = policy.routeOutbound(input);
    expect(decision.kind).toBe("deliver");
    if (decision.kind !== "deliver") return;
    expect(decision.target.channelBindingId).toBe("binding-slack-1");
    expect(decision.target.senderId).toBe("U123");
    expect(decision.target.format).toBe("markdown");
    expect(decision.target.replyToMessageId).toBe("1700000000.000100");
  });

  it("uses card format for approval_card outbound drafts", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: {
        kind: "approval_card",
        approvalId: "approval-1",
        actionToken: "tok-1",
      },
      inboundContext: {
        channelType: "slack",
        channelBindingId: "b",
        conversationId: "c",
      },
    });
    expect(decision.kind).toBe("deliver");
    if (decision.kind !== "deliver") return;
    expect(decision.target.format).toBe("card");
  });

  it("falls back senderId to employeeDefaultSenderId when inbound has none", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: { kind: "assistant_message", markdown: "x" },
      inboundContext: {
        channelType: "telegram",
        channelBindingId: "b-tg",
        conversationId: "c",
      },
      employeeDefaultSenderId: "agent-emp-7",
    });
    expect(decision.kind).toBe("deliver");
    if (decision.kind !== "deliver") return;
    expect(decision.target.senderId).toBe("agent-emp-7");
  });

  it("falls back senderId to 'agent' when neither inbound nor employee default has one", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: { kind: "assistant_message", markdown: "x" },
      inboundContext: {
        channelType: "web",
        channelBindingId: "b-web",
        conversationId: "c",
      },
    });
    if (decision.kind !== "deliver") throw new Error("expected deliver");
    expect(decision.target.senderId).toBe("agent");
  });

  it("uses employee default channel binding when no inbound context is present", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: { kind: "assistant_message", markdown: "hello" },
      employeeDefaultChannelBindingId: "b-default",
      employeeDefaultSenderId: "agent-emp-9",
    });
    expect(decision.kind).toBe("deliver");
    if (decision.kind !== "deliver") return;
    expect(decision.target.channelBindingId).toBe("b-default");
    expect(decision.target.senderId).toBe("agent-emp-9");
    expect(decision.target.replyToMessageId).toBeUndefined();
    expect(decision.target.format).toBe("markdown");
  });

  it("skips with no_inbound_context_and_no_employee_default when neither is set", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: { kind: "assistant_message", markdown: "hello" },
    });
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toBe("no_inbound_context_and_no_employee_default");
  });

  it("does not include replyToMessageId when inbound has no originalMessageId", () => {
    const policy = createStickyChannelRoutingPolicy();
    const decision = policy.routeOutbound({
      outboundDraft: { kind: "assistant_message", markdown: "x" },
      inboundContext: {
        channelType: "desktop",
        channelBindingId: "b-d",
        conversationId: "c",
        senderId: "u",
      },
    });
    if (decision.kind !== "deliver") throw new Error("expected deliver");
    expect(decision.target.replyToMessageId).toBeUndefined();
  });
});
