// P6 — signal-driven promotion policy unit tests.

import { describe, expect, it } from "vitest";
import {
  createSignalDrivenPromotionPolicy,
  signalQualifies,
  SIGNAL_DRIVEN_POLICY_VERSION,
} from "../policies/signal-driven.js";
import type { PromotionEvaluationInput } from "../task-promotion-policy.js";

const base: PromotionEvaluationInput = {
  reason: "tool_call",
  candidateTitle: "Look up Acme in HubSpot",
  agentRunId: "run-1",
  orgId: "org-1",
  employeeId: "emp-1",
  sourceConversationId: "conv-1",
};

describe("signal-driven promotion policy", () => {
  const policy = createSignalDrivenPromotionPolicy();

  it("promotes on the first EXTERNAL tool call (read)", () => {
    const decision = policy.evaluate({
      ...base,
      toolName: "hubspot_search",
      toolClass: "external",
      accessMode: "read",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["tool_used"]);
    expect(decision.draft.metadata).toMatchObject({
      toolName: "hubspot_search",
      toolClass: "external",
      accessMode: "read",
      promotedByPolicyVersion: SIGNAL_DRIVEN_POLICY_VERSION,
    });
  });

  it("promotes on a WORKSPACE tool call (read)", () => {
    const decision = policy.evaluate({
      ...base,
      toolName: "grep",
      toolClass: "workspace",
      accessMode: "read",
    });
    expect(decision.kind).toBe("promote");
  });

  it("promotes on a WORKSPACE tool call (write)", () => {
    const decision = policy.evaluate({
      ...base,
      toolName: "write_file",
      toolClass: "workspace",
      accessMode: "write",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.metadata?.accessMode).toBe("write");
  });

  it("promotes on an EXTERNAL tool call (write)", () => {
    const decision = policy.evaluate({
      ...base,
      toolName: "gmail_send_email",
      toolClass: "external",
      accessMode: "write",
    });
    expect(decision.kind).toBe("promote");
  });

  it("DEFERS a lone local_compute tool call (never a promotion signal)", () => {
    const decision = policy.evaluate({
      ...base,
      toolName: "result_read",
      toolClass: "local_compute",
      accessMode: "read",
    });
    expect(decision.kind).toBe("defer");
    if (decision.kind !== "defer") return;
    expect(decision.reason).toMatch(/local_compute/);
  });

  it("promotes independently on artifact_produced", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "artifact_produced",
      candidateTitle: "Generate the report",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["artifact_produced"]);
    // No tool metadata for a non-tool signal — only the policy version stamp.
    expect(decision.draft.metadata?.toolName).toBeUndefined();
    expect(decision.draft.metadata?.promotedByPolicyVersion).toBe(
      SIGNAL_DRIVEN_POLICY_VERSION,
    );
  });

  it("promotes independently on approval_hit", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "approval_hit",
      candidateTitle: "Send the invoice",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["approval_hit"]);
  });

  it("promotes on external_trigger with triggerType external_trigger", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "external_trigger",
      candidateTitle: "Monday 9pm recap",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["external_trigger"]);
    expect(decision.draft.triggerType).toBe("external_trigger");
  });

  it("promotes on subtask_spawned with triggerType parent_task", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "subtask_spawned",
      candidateTitle: "Subtask: extract the figures",
      parentTaskId: "task-parent-1",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["subtask_spawned"]);
    expect(decision.draft.triggerType).toBe("parent_task");
  });

  it("maps the legacy explicit_create_task alias to user_explicit", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "explicit_create_task",
      candidateTitle: "Track this follow-up",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.promotionReasons).toEqual(["user_explicit"]);
    expect(decision.draft.triggerType).toBe("chat");
  });

  it("stamps promotedByPolicyVersion on every promote", () => {
    const decision = policy.evaluate({
      ...base,
      reason: "user_explicit",
      candidateTitle: "x",
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.metadata?.promotedByPolicyVersion).toBe(
      SIGNAL_DRIVEN_POLICY_VERSION,
    );
  });
});

describe("signalQualifies", () => {
  it("qualifies every non-tool signal", () => {
    for (const reason of [
      "external_trigger",
      "subtask_spawned",
      "user_explicit",
      "explicit_create_task",
      "approval_hit",
      "artifact_produced",
    ] as const) {
      expect(signalQualifies({ ...base, reason })).toBe(true);
    }
  });

  it("qualifies a tool_call only for external/workspace", () => {
    expect(
      signalQualifies({ ...base, reason: "tool_call", toolClass: "external" }),
    ).toBe(true);
    expect(
      signalQualifies({ ...base, reason: "tool_call", toolClass: "workspace" }),
    ).toBe(true);
    expect(
      signalQualifies({
        ...base,
        reason: "tool_call",
        toolClass: "local_compute",
      }),
    ).toBe(false);
    // An unclassified tool call does not qualify (fail safe — but the
    // registry-completeness test guarantees classification at the source).
    expect(signalQualifies({ ...base, reason: "tool_call" })).toBe(false);
  });
});
