import { describe, expect, it } from "vitest";
import {
  PromotedTaskDraftSchema,
  PromotedTaskMetadataSchema,
  PromotedTaskPrioritySchema,
  PromotedTaskStatusSchema,
} from "../promoted-task-draft.js";

const baseRaw = {
  orgId: "org-1",
  employeeId: "emp-1",
  title: "Process Q2 invoices",
  sourceAgentRunId: "run-1",
};

describe("PromotedTaskDraftSchema", () => {
  it("rejects empty title", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      title: "",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects title over 256 chars", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      title: "x".repeat(257),
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts title at the 256 char bound", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      title: "x".repeat(256),
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects description over 4000 chars", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      description: "x".repeat(4001),
    });
    expect(parsed.success).toBe(false);
  });

  it("caps description at 4000 chars", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      description: "x".repeat(4000),
    });
    expect(parsed.success).toBe(true);
  });

  it("defaults status to running_active and priority to normal", () => {
    const parsed = PromotedTaskDraftSchema.parse(baseRaw);
    expect(parsed.status).toBe("running_active");
    expect(parsed.priority).toBe("normal");
    expect(parsed.triggerType).toBe("user_explicit");
    expect(parsed.promotionReasons).toEqual(["user_explicit"]);
    expect(parsed.description).toBe("");
  });

  it("rejects unknown status values not in the Convex enum", () => {
    // 'pending' is NOT a valid Convex task status — see the Risk note in
    // the worker report. The draft schema must reject it to keep the
    // boundary tight.
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      status: "pending",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown priority values", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      priority: "p0",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown extra fields (strict)", () => {
    const parsed = PromotedTaskDraftSchema.safeParse({
      ...baseRaw,
      surpriseField: "uh oh",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects oversized metadata key count", () => {
    const big: Record<string, string> = {};
    for (let i = 0; i < 33; i += 1) {
      big[`k${i}`] = "v";
    }
    const parsed = PromotedTaskMetadataSchema.safeParse(big);
    expect(parsed.success).toBe(false);
  });

  it("rejects oversized metadata value length", () => {
    const parsed = PromotedTaskMetadataSchema.safeParse({
      key: "x".repeat(2001),
    });
    expect(parsed.success).toBe(false);
  });

  it("PromotedTaskStatusSchema enumerates the locked Convex literals", () => {
    expect(PromotedTaskStatusSchema.options).toEqual([
      "running_active",
      "waiting_approval",
      "waiting_user_input",
      "waiting_external",
      "completed",
      "cancelled",
      "failed",
      "expired",
    ]);
  });

  it("PromotedTaskPrioritySchema enumerates the locked Convex literals", () => {
    expect(PromotedTaskPrioritySchema.options).toEqual([
      "low",
      "normal",
      "high",
      "urgent",
    ]);
  });
});
