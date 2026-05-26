import { describe, expect, it } from "vitest";
import { namespace, type MemoryScope } from "../../memory/scope.js";
import { createEmployeeRuntime } from "../factory.js";
import type { EmployeeRuntimeConfig } from "../types.js";

const validConfig: EmployeeRuntimeConfig = {
  orgId: "acme",
  employeeId: "emp1",
  displayName: "Ada Lovelace",
  role: "Research Assistant",
};

describe("createEmployeeRuntime", () => {
  it("returns the validated config", () => {
    const runtime = createEmployeeRuntime(validConfig);
    expect(runtime.config).toEqual(validConfig);
  });

  it("memoryNamespace matches namespace() for an employee scope", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const scope: MemoryScope = {
      kind: "employee",
      orgId: "acme",
      employeeId: "emp1",
    };
    expect(runtime.memoryNamespace(scope)).toBe(namespace(scope));
    expect(runtime.memoryNamespace(scope)).toBe("org:acme:emp:emp1");
  });

  it("memoryNamespace matches namespace() for an org scope", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const scope: MemoryScope = { kind: "org", orgId: "acme" };
    expect(runtime.memoryNamespace(scope)).toBe(namespace(scope));
    expect(runtime.memoryNamespace(scope)).toBe("org:acme");
  });

  it("buildIdentity bakes in orgId and employeeId and defaults userId", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const identity = runtime.buildIdentity();
    expect(identity).toEqual({
      orgId: "acme",
      employeeId: "emp1",
      userId: "emp1",
    });
  });

  it("buildIdentity threads conversationId and taskId overrides", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const identity = runtime.buildIdentity({
      conversationId: "conv-1",
      taskId: "task-7",
    });
    expect(identity.conversationId).toBe("conv-1");
    expect(identity.taskId).toBe("task-7");
  });

  it("buildIdentity allows overriding userId per call", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const identity = runtime.buildIdentity({ userId: "user-42" });
    expect(identity.userId).toBe("user-42");
  });

  it("buildIdentity omits empty optional fields", () => {
    const runtime = createEmployeeRuntime(validConfig);
    const identity = runtime.buildIdentity({
      conversationId: "",
      taskId: null,
    });
    expect("conversationId" in identity).toBe(false);
    expect("taskId" in identity).toBe(false);
  });

  it("throws on invalid config (empty orgId)", () => {
    expect(() =>
      createEmployeeRuntime({ ...validConfig, orgId: "" }),
    ).toThrow();
  });

  it("throws on invalid config (empty employeeId)", () => {
    expect(() =>
      createEmployeeRuntime({ ...validConfig, employeeId: "" }),
    ).toThrow();
  });

  it("throws on invalid config (empty displayName)", () => {
    expect(() =>
      createEmployeeRuntime({ ...validConfig, displayName: "" }),
    ).toThrow();
  });

  it("throws on invalid config (persona over 4000 chars)", () => {
    expect(() =>
      createEmployeeRuntime({
        ...validConfig,
        persona: "x".repeat(4001),
      }),
    ).toThrow();
  });

  it("accepts optional persona/defaultModelHint/defaultChannelBindingId", () => {
    const runtime = createEmployeeRuntime({
      ...validConfig,
      persona: "Likes precise answers.",
      defaultModelHint: "anthropic/claude-sonnet-4.6",
      defaultChannelBindingId: "cb-slack-1",
    });
    expect(runtime.config.persona).toBe("Likes precise answers.");
    expect(runtime.config.defaultModelHint).toBe(
      "anthropic/claude-sonnet-4.6",
    );
    expect(runtime.config.defaultChannelBindingId).toBe("cb-slack-1");
  });
});
