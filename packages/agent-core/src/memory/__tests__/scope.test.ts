import { describe, expect, it } from "vitest";
import {
  MemoryScopeSchema,
  namespace,
  type MemoryScope,
} from "../scope.js";

describe("namespace builder", () => {
  it("emits the exact string for `org`", () => {
    const scope: MemoryScope = { kind: "org", orgId: "acme" };
    expect(namespace(scope)).toBe("org:acme");
  });

  it("emits the exact string for `employee`", () => {
    const scope: MemoryScope = {
      kind: "employee",
      orgId: "acme",
      employeeId: "emp1",
    };
    expect(namespace(scope)).toBe("org:acme:emp:emp1");
  });

  it("emits the exact string for `user`", () => {
    const scope: MemoryScope = {
      kind: "user",
      orgId: "acme",
      userId: "u1",
    };
    expect(namespace(scope)).toBe("org:acme:user:u1");
  });

  it("emits the exact string for `project`", () => {
    const scope: MemoryScope = {
      kind: "project",
      orgId: "acme",
      projectId: "p1",
    };
    expect(namespace(scope)).toBe("org:acme:proj:p1");
  });

  it("emits the exact string for `channel`", () => {
    const scope: MemoryScope = {
      kind: "channel",
      orgId: "acme",
      channelBindingId: "cb1",
    };
    expect(namespace(scope)).toBe("org:acme:chan:cb1");
  });

  it("emits the exact string for `conversation`", () => {
    const scope: MemoryScope = {
      kind: "conversation",
      orgId: "acme",
      conversationId: "conv1",
    };
    expect(namespace(scope)).toBe("org:acme:conv:conv1");
  });

  it("emits the exact string for `employeeDigests`", () => {
    const scope: MemoryScope = {
      kind: "employeeDigests",
      orgId: "acme",
      employeeId: "emp1",
    };
    expect(namespace(scope)).toBe("org:acme:emp:emp1:digests");
  });

  it("emits the exact string for `task`", () => {
    const scope: MemoryScope = {
      kind: "task",
      orgId: "acme",
      taskId: "t1",
    };
    expect(namespace(scope)).toBe("org:acme:task:t1");
  });
});

describe("MemoryScopeSchema", () => {
  it("accepts every kind", () => {
    const cases: readonly MemoryScope[] = [
      { kind: "org", orgId: "o" },
      { kind: "employee", orgId: "o", employeeId: "e" },
      { kind: "user", orgId: "o", userId: "u" },
      { kind: "project", orgId: "o", projectId: "p" },
      { kind: "channel", orgId: "o", channelBindingId: "c" },
      { kind: "conversation", orgId: "o", conversationId: "c" },
      { kind: "employeeDigests", orgId: "o", employeeId: "e" },
      { kind: "task", orgId: "o", taskId: "t" },
    ];
    for (const scope of cases) {
      expect(MemoryScopeSchema.parse(scope)).toEqual(scope);
    }
  });

  it("rejects unknown kinds", () => {
    expect(() => MemoryScopeSchema.parse({ kind: "team", orgId: "o" })).toThrow();
  });

  it("rejects empty orgId", () => {
    expect(() => MemoryScopeSchema.parse({ kind: "org", orgId: "" })).toThrow();
  });
});
