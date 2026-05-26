import { describe, expect, it } from "vitest";
import {
  buildRuntimeIdentityContext,
  RuntimeIdentityContextSchema,
} from "../identity-context.js";

describe("buildRuntimeIdentityContext", () => {
  it("defaults userId to employeeId when userId is omitted", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
    });
    expect(ctx).toEqual({
      orgId: "acme",
      employeeId: "emp1",
      userId: "emp1",
    });
  });

  it("uses the supplied userId when present", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
      userId: "user-42",
    });
    expect(ctx.userId).toBe("user-42");
  });

  it("defaults userId to employeeId when userId is null", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
      userId: null,
    });
    expect(ctx.userId).toBe("emp1");
  });

  it("defaults userId to employeeId when userId is an empty string", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
      userId: "",
    });
    expect(ctx.userId).toBe("emp1");
  });

  it("omits conversationId when undefined, null, or empty", () => {
    for (const conversationId of [undefined, null, ""] as const) {
      const ctx = buildRuntimeIdentityContext({
        orgId: "acme",
        employeeId: "emp1",
        conversationId,
      });
      expect("conversationId" in ctx).toBe(false);
    }
  });

  it("includes conversationId when present and non-empty", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
      conversationId: "conv-1",
    });
    expect(ctx.conversationId).toBe("conv-1");
  });

  it("omits taskId when undefined, null, or empty", () => {
    for (const taskId of [undefined, null, ""] as const) {
      const ctx = buildRuntimeIdentityContext({
        orgId: "acme",
        employeeId: "emp1",
        taskId,
      });
      expect("taskId" in ctx).toBe(false);
    }
  });

  it("includes taskId when present and non-empty", () => {
    const ctx = buildRuntimeIdentityContext({
      orgId: "acme",
      employeeId: "emp1",
      taskId: "task-7",
    });
    expect(ctx.taskId).toBe("task-7");
  });

  it("rejects empty orgId", () => {
    expect(() =>
      buildRuntimeIdentityContext({ orgId: "", employeeId: "emp1" }),
    ).toThrow();
  });

  it("rejects empty employeeId", () => {
    expect(() =>
      buildRuntimeIdentityContext({ orgId: "acme", employeeId: "" }),
    ).toThrow();
  });
});

describe("RuntimeIdentityContextSchema", () => {
  it("accepts a fully-populated context", () => {
    const parsed = RuntimeIdentityContextSchema.parse({
      orgId: "acme",
      employeeId: "emp1",
      userId: "user-42",
      conversationId: "conv-1",
      taskId: "task-7",
    });
    expect(parsed.taskId).toBe("task-7");
  });

  it("rejects empty userId", () => {
    expect(() =>
      RuntimeIdentityContextSchema.parse({
        orgId: "acme",
        employeeId: "emp1",
        userId: "",
      }),
    ).toThrow();
  });
});
