import { describe, expect, it } from "vitest";
import { createInMemoryBillingMeter } from "../in-memory-billing-meter.js";
import type { AfterToolCallInput } from "../billing-metering-port.js";
import type {
  ModelUsageInput,
  ToolCallBillingInput,
} from "../billing-types.js";

function baseToolInput(
  overrides: Partial<ToolCallBillingInput> = {},
): ToolCallBillingInput {
  return {
    runId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    toolName: "send_message",
    descriptorRisk: "low",
    eventId: "evt-1",
    ...overrides,
  };
}

function baseAfterInput(
  overrides: Partial<AfterToolCallInput> = {},
): AfterToolCallInput {
  return {
    ...baseToolInput(),
    actualDurationMs: 100,
    success: true,
    ...overrides,
  };
}

function baseUsageInput(
  overrides: Partial<ModelUsageInput> = {},
): ModelUsageInput {
  return {
    runId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    providerId: "anthropic",
    modelId: "claude-3-5-sonnet",
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 1234,
    eventId: "usage-1",
    ...overrides,
  };
}

describe("createInMemoryBillingMeter", () => {
  it("beforeToolCall always allows and increments toolCallsStarted", async () => {
    const meter = createInMemoryBillingMeter();
    const decision = await meter.beforeToolCall(baseToolInput());
    expect(decision).toEqual({ allow: true });
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsStarted).toBe(1);
    expect(snap?.toolCallsCompleted).toBe(0);
  });

  it("beforeToolCall allows even with critical risk", async () => {
    const meter = createInMemoryBillingMeter();
    const decision = await meter.beforeToolCall(
      baseToolInput({ descriptorRisk: "critical" }),
    );
    expect(decision.allow).toBe(true);
  });

  it("afterToolCall increments completed and succeeded counters and records duration", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.afterToolCall(
      baseAfterInput({ actualDurationMs: 250, success: true }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsCompleted).toBe(1);
    expect(snap?.toolCallsSucceeded).toBe(1);
    expect(snap?.toolCallsFailed).toBe(0);
    expect(snap?.totalToolDurationMs).toBe(250);
  });

  it("afterToolCall records failures separately", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.afterToolCall(
      baseAfterInput({
        eventId: "evt-fail",
        actualDurationMs: 50,
        success: false,
      }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsCompleted).toBe(1);
    expect(snap?.toolCallsSucceeded).toBe(0);
    expect(snap?.toolCallsFailed).toBe(1);
    expect(snap?.totalToolDurationMs).toBe(50);
  });

  it("recordModelUsage accumulates input/output tokens and duration", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.recordModelUsage(
      baseUsageInput({
        eventId: "u-1",
        inputTokens: 100,
        outputTokens: 50,
        durationMs: 1000,
      }),
    );
    await meter.recordModelUsage(
      baseUsageInput({
        eventId: "u-2",
        inputTokens: 200,
        outputTokens: 75,
        durationMs: 500,
      }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.totalInputTokens).toBe(300);
    expect(snap?.totalOutputTokens).toBe(125);
    expect(snap?.totalModelDurationMs).toBe(1500);
  });

  it("beforeToolCall is idempotent on (runId, eventId)", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(baseToolInput());
    await meter.beforeToolCall(baseToolInput());
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsStarted).toBe(1);
  });

  it("afterToolCall is idempotent on (runId, eventId)", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.afterToolCall(
      baseAfterInput({ actualDurationMs: 100, success: true }),
    );
    await meter.afterToolCall(
      baseAfterInput({ actualDurationMs: 100, success: true }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsCompleted).toBe(1);
    expect(snap?.toolCallsSucceeded).toBe(1);
    expect(snap?.totalToolDurationMs).toBe(100);
  });

  it("recordModelUsage is idempotent on (runId, eventId)", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.recordModelUsage(baseUsageInput());
    await meter.recordModelUsage(baseUsageInput());
    const snap = meter.snapshot("org-1");
    expect(snap?.totalInputTokens).toBe(100);
    expect(snap?.totalOutputTokens).toBe(50);
    expect(snap?.totalModelDurationMs).toBe(1234);
  });

  it("idempotency is per-method: same eventId across before/after counts each once", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(baseToolInput({ eventId: "shared" }));
    await meter.afterToolCall(
      baseAfterInput({
        eventId: "shared",
        actualDurationMs: 10,
        success: true,
      }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsStarted).toBe(1);
    expect(snap?.toolCallsCompleted).toBe(1);
  });

  it("idempotency keys differ across runIds", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(
      baseToolInput({ runId: "run-a", eventId: "evt-x" }),
    );
    await meter.beforeToolCall(
      baseToolInput({ runId: "run-b", eventId: "evt-x" }),
    );
    const snap = meter.snapshot("org-1");
    expect(snap?.toolCallsStarted).toBe(2);
  });

  it("multi-org isolation: counters per orgId stay separate", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(
      baseToolInput({ orgId: "org-a", eventId: "a" }),
    );
    await meter.beforeToolCall(
      baseToolInput({ orgId: "org-a", eventId: "b" }),
    );
    await meter.beforeToolCall(
      baseToolInput({ orgId: "org-b", eventId: "c" }),
    );
    const a = meter.snapshot("org-a");
    const b = meter.snapshot("org-b");
    expect(a?.toolCallsStarted).toBe(2);
    expect(b?.toolCallsStarted).toBe(1);
  });

  it("snapshot returns null for unknown orgId", () => {
    const meter = createInMemoryBillingMeter();
    expect(meter.snapshot("nobody")).toBeNull();
  });

  it("snapshotAll exposes every seen org", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(
      baseToolInput({ orgId: "org-a", eventId: "a" }),
    );
    await meter.beforeToolCall(
      baseToolInput({ orgId: "org-b", eventId: "b" }),
    );
    const all = meter.snapshotAll();
    expect(all.size).toBe(2);
    expect(all.has("org-a")).toBe(true);
    expect(all.has("org-b")).toBe(true);
  });

  it("beforeToolCall throws on invalid input (negative estimatedDurationMs)", async () => {
    const meter = createInMemoryBillingMeter();
    await expect(
      meter.beforeToolCall(
        baseToolInput({
          estimatedDurationMs: -1,
        }) as ToolCallBillingInput,
      ),
    ).rejects.toThrow();
  });

  it("afterToolCall throws on invalid input (negative actualDurationMs)", async () => {
    const meter = createInMemoryBillingMeter();
    await expect(
      meter.afterToolCall(
        baseAfterInput({ actualDurationMs: -1 }) as AfterToolCallInput,
      ),
    ).rejects.toThrow();
  });

  it("recordModelUsage throws on negative tokens", async () => {
    const meter = createInMemoryBillingMeter();
    await expect(
      meter.recordModelUsage(
        baseUsageInput({ inputTokens: -1 }) as ModelUsageInput,
      ),
    ).rejects.toThrow();
  });

  it("recordModelUsage throws on missing required fields", async () => {
    const meter = createInMemoryBillingMeter();
    await expect(
      meter.recordModelUsage({
        runId: "run-1",
        orgId: "org-1",
      } as unknown as ModelUsageInput),
    ).rejects.toThrow();
  });

  it("end-to-end: before/after/usage produces a coherent snapshot", async () => {
    const meter = createInMemoryBillingMeter();
    await meter.beforeToolCall(
      baseToolInput({ eventId: "tc-1" }),
    );
    await meter.afterToolCall(
      baseAfterInput({
        eventId: "tc-1-done",
        actualDurationMs: 250,
        success: true,
      }),
    );
    await meter.recordModelUsage(baseUsageInput({ eventId: "u-1" }));
    const snap = meter.snapshot("org-1");
    expect(snap).toEqual({
      orgId: "org-1",
      toolCallsStarted: 1,
      toolCallsCompleted: 1,
      toolCallsSucceeded: 1,
      toolCallsFailed: 0,
      totalToolDurationMs: 250,
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalModelDurationMs: 1234,
    });
  });
});
