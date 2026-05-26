import { describe, expect, it } from "vitest";
import {
  ChannelTypeSchema,
  InboundChannelContextSchema,
} from "../inbound-channel-context.js";

describe("ChannelTypeSchema", () => {
  it("accepts the five literal channel types", () => {
    for (const t of ["slack", "telegram", "whatsapp", "web", "desktop"]) {
      expect(ChannelTypeSchema.safeParse(t).success).toBe(true);
    }
  });

  it("rejects unknown channel types", () => {
    expect(ChannelTypeSchema.safeParse("discord").success).toBe(false);
    expect(ChannelTypeSchema.safeParse("").success).toBe(false);
  });
});

describe("InboundChannelContextSchema", () => {
  it("parses a minimal valid context", () => {
    const parsed = InboundChannelContextSchema.parse({
      channelType: "slack",
      channelBindingId: "binding-1",
      conversationId: "conv-1",
    });
    expect(parsed.channelType).toBe("slack");
    expect(parsed.channelBindingId).toBe("binding-1");
    expect(parsed.conversationId).toBe("conv-1");
    expect(parsed.originalMessageId).toBeUndefined();
    expect(parsed.senderId).toBeUndefined();
  });

  it("parses a context with optional fields", () => {
    const parsed = InboundChannelContextSchema.parse({
      channelType: "telegram",
      channelBindingId: "binding-2",
      conversationId: "conv-2",
      originalMessageId: "tg-msg-9",
      senderId: "user-42",
    });
    expect(parsed.originalMessageId).toBe("tg-msg-9");
    expect(parsed.senderId).toBe("user-42");
  });

  it("rejects unknown extra keys (strict)", () => {
    const result = InboundChannelContextSchema.safeParse({
      channelType: "slack",
      channelBindingId: "binding-1",
      conversationId: "conv-1",
      extra: "not allowed",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty bounded ids", () => {
    expect(
      InboundChannelContextSchema.safeParse({
        channelType: "slack",
        channelBindingId: "",
        conversationId: "conv-1",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown channelType literal at runtime (mirrors @revsmith/channels)", () => {
    expect(
      InboundChannelContextSchema.safeParse({
        channelType: "discord",
        channelBindingId: "b",
        conversationId: "c",
      }).success,
    ).toBe(false);
  });
});
