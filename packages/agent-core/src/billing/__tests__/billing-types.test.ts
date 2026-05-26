import { describe, expect, it } from "vitest";
import {
  ModelUsageInputSchema,
  ToolCallBillingInputSchema,
} from "../billing-types.js";

describe("ToolCallBillingInputSchema", () => {
  const valid = {
    runId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    toolName: "send_message",
    descriptorRisk: "low",
    eventId: "evt-1",
  };

  it("parses a minimal valid input", () => {
    const result = ToolCallBillingInputSchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it("parses with optional estimatedDurationMs", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      estimatedDurationMs: 1234,
    });
    expect(result.success).toBe(true);
  });

  it("rejects negative estimatedDurationMs", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      estimatedDurationMs: -1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty runId", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      runId: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty toolName", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      toolName: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown descriptorRisk", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      descriptorRisk: "extreme",
    });
    expect(result.success).toBe(false);
  });

  it("accepts each declared descriptorRisk value", () => {
    for (const risk of ["low", "medium", "high", "critical"] as const) {
      const result = ToolCallBillingInputSchema.safeParse({
        ...valid,
        descriptorRisk: risk,
      });
      expect(result.success).toBe(true);
    }
  });

  it("rejects unknown extra fields (strict)", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      extra: "nope",
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing required fields", () => {
    const { runId: _runId, ...rest } = valid;
    const result = ToolCallBillingInputSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it("rejects oversized toolName (> 256 chars)", () => {
    const result = ToolCallBillingInputSchema.safeParse({
      ...valid,
      toolName: "x".repeat(257),
    });
    expect(result.success).toBe(false);
  });
});

describe("ModelUsageInputSchema", () => {
  const valid = {
    runId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    providerId: "anthropic",
    modelId: "claude-3-5-sonnet",
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 1234,
    eventId: "evt-1",
  };

  it("parses a minimal valid input", () => {
    const result = ModelUsageInputSchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it("rejects negative inputTokens", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      inputTokens: -1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-integer inputTokens", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      inputTokens: 1.5,
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative outputTokens", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      outputTokens: -1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative durationMs", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      durationMs: -1,
    });
    expect(result.success).toBe(false);
  });

  it("accepts zero tokens and duration", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty providerId", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      providerId: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty modelId", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      modelId: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown extra fields (strict)", () => {
    const result = ModelUsageInputSchema.safeParse({
      ...valid,
      extra: "nope",
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing required fields", () => {
    const { eventId: _eventId, ...rest } = valid;
    const result = ModelUsageInputSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });
});
