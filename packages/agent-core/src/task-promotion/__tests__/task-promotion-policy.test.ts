import { describe, expect, it } from "vitest";
import { createExplicitOnlyPromotionPolicy } from "../policies/explicit-only.js";
import {
  PromotionEvaluationInputSchema,
  type PromotionEvaluationInput,
} from "../task-promotion-policy.js";

const baseInput: PromotionEvaluationInput = {
  reason: "explicit_create_task",
  candidateTitle: "Send weekly client report",
  candidateDescription: "Compose and send the Friday digest.",
  agentRunId: "run-1",
  orgId: "org-1",
  employeeId: "emp-1",
  workflowRunId: "wfr-1",
  sourceConversationId: "conv-1",
  todoId: "todo-42",
};

describe("PromotionEvaluationInputSchema", () => {
  it("rejects empty candidateTitle", () => {
    const parsed = PromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      candidateTitle: "",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown reason", () => {
    const parsed = PromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      reason: "spontaneous_combustion",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects description over 4000 chars", () => {
    const parsed = PromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      candidateDescription: "x".repeat(4001),
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts a valid candidate", () => {
    const parsed = PromotionEvaluationInputSchema.safeParse(baseInput);
    expect(parsed.success).toBe(true);
  });
});

describe("explicit-only promotion policy", () => {
  const policy = createExplicitOnlyPromotionPolicy();

  it("promotes on reason explicit_create_task", () => {
    const decision = policy.evaluate(baseInput);
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.title).toBe("Send weekly client report");
    expect(decision.draft.sourceAgentRunId).toBe("run-1");
    expect(decision.draft.sourceTodoId).toBe("todo-42");
    expect(decision.draft.status).toBe("running_active");
    expect(decision.draft.priority).toBe("normal");
    expect(decision.draft.promotionReasons).toEqual(["user_explicit"]);
    expect(decision.draft.triggerType).toBe("user_explicit");
    expect(decision.draft.sourceConversationId).toBe("conv-1");
    expect(decision.draft.sourceWorkflowRunId).toBe("wfr-1");
  });

  it("defers todos_completed", () => {
    const decision = policy.evaluate({
      ...baseInput,
      reason: "todos_completed",
    });
    expect(decision.kind).toBe("defer");
    if (decision.kind !== "defer") return;
    expect(decision.reason).toMatch(/todos_completed/);
  });

  it("defers long_running", () => {
    const decision = policy.evaluate({
      ...baseInput,
      reason: "long_running",
    });
    expect(decision.kind).toBe("defer");
  });

  it("defers schedule_request", () => {
    const decision = policy.evaluate({
      ...baseInput,
      reason: "schedule_request",
    });
    expect(decision.kind).toBe("defer");
  });

  it("defers channel_trigger", () => {
    const decision = policy.evaluate({
      ...baseInput,
      reason: "channel_trigger",
    });
    expect(decision.kind).toBe("defer");
  });

  it("promotes with empty description default", () => {
    const decision = policy.evaluate({
      ...baseInput,
      candidateDescription: undefined,
    });
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.description).toBe("");
  });
});
