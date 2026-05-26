import { describe, expect, it } from "vitest";
import {
  DeliveryFormatSchema,
  DeliveryTargetSchema,
} from "../delivery-target.js";

describe("DeliveryFormatSchema", () => {
  it("accepts text/markdown/card", () => {
    for (const f of ["text", "markdown", "card"]) {
      expect(DeliveryFormatSchema.safeParse(f).success).toBe(true);
    }
  });

  it("rejects unknown format", () => {
    expect(DeliveryFormatSchema.safeParse("html").success).toBe(false);
  });
});

describe("DeliveryTargetSchema", () => {
  it("parses a minimal valid target", () => {
    const parsed = DeliveryTargetSchema.parse({
      channelBindingId: "binding-1",
      senderId: "agent",
      format: "markdown",
    });
    expect(parsed.recipientHints).toBeUndefined();
    expect(parsed.replyToMessageId).toBeUndefined();
  });

  it("parses recipientHints up to 8", () => {
    const hints = Array.from({ length: 8 }, (_, i) => `hint-${i}`);
    const parsed = DeliveryTargetSchema.parse({
      channelBindingId: "b",
      senderId: "s",
      format: "text",
      recipientHints: hints,
    });
    expect(parsed.recipientHints).toHaveLength(8);
  });

  it("rejects more than 8 recipientHints", () => {
    const hints = Array.from({ length: 9 }, (_, i) => `hint-${i}`);
    const result = DeliveryTargetSchema.safeParse({
      channelBindingId: "b",
      senderId: "s",
      format: "text",
      recipientHints: hints,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a recipientHint longer than 256 chars", () => {
    const result = DeliveryTargetSchema.safeParse({
      channelBindingId: "b",
      senderId: "s",
      format: "text",
      recipientHints: ["x".repeat(257)],
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown extra keys (strict)", () => {
    const result = DeliveryTargetSchema.safeParse({
      channelBindingId: "b",
      senderId: "s",
      format: "card",
      extra: 1,
    });
    expect(result.success).toBe(false);
  });
});
