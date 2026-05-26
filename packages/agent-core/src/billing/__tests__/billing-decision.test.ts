import { describe, expect, it } from "vitest";
import { BillingDecisionSchema } from "../billing-decision.js";

describe("BillingDecisionSchema", () => {
  it("parses minimal allow decision", () => {
    const result = BillingDecisionSchema.safeParse({ allow: true });
    expect(result.success).toBe(true);
  });

  it("parses minimal deny decision", () => {
    const result = BillingDecisionSchema.safeParse({ allow: false });
    expect(result.success).toBe(true);
  });

  it("parses with all optional fields", () => {
    const result = BillingDecisionSchema.safeParse({
      allow: false,
      reason: "budget exhausted",
      estimatedCostUsd: 0.05,
      budgetRemainingUsd: -0.01,
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing allow flag", () => {
    const result = BillingDecisionSchema.safeParse({
      reason: "no allow",
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-boolean allow", () => {
    const result = BillingDecisionSchema.safeParse({ allow: "yes" });
    expect(result.success).toBe(false);
  });

  it("rejects negative estimatedCostUsd", () => {
    const result = BillingDecisionSchema.safeParse({
      allow: true,
      estimatedCostUsd: -1,
    });
    expect(result.success).toBe(false);
  });

  it("allows negative budgetRemainingUsd (overdraft)", () => {
    const result = BillingDecisionSchema.safeParse({
      allow: true,
      budgetRemainingUsd: -5,
    });
    expect(result.success).toBe(true);
  });

  it("rejects oversized reason (> 256 chars)", () => {
    const result = BillingDecisionSchema.safeParse({
      allow: false,
      reason: "x".repeat(257),
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown extra fields (strict)", () => {
    const result = BillingDecisionSchema.safeParse({
      allow: true,
      extra: "nope",
    });
    expect(result.success).toBe(false);
  });
});
