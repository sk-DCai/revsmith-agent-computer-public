// Vitest suite for the delta-sync DTO schemas (P3 — mutable-entity delta sync).
// Mirrors the agent-host-ipc.test.ts structure.

import { describe, expect, it } from "vitest";
import {
  ApprovalDeltaSchema,
  assertNoDerivedCounters,
  DERIVED_COUNTER_FIELDS,
  GraphDeltaSchema,
  MessageInsertSchema,
  MutableDeltaSchema,
  ScheduleDeltaSchema,
  stripDerivedCounters,
  SyncCursorSchema,
  TaskDeltaSchema,
} from "./sync-delta.js";

function baseTaskDelta() {
  return {
    family: "task" as const,
    taskId: "task_1",
    conversationId: "conv_1",
    orgId: "org_1",
    status: "running_active",
    title: "Investigate flake",
    description: "Reproduce and report",
    rev: 3,
    deletedAt: null,
    updatedAt: 1_700_000_000_000,
    requestId: null,
    payload: { status: "running_active", title: "Investigate flake" },
  };
}

describe("TaskDeltaSchema", () => {
  it("accepts a well-formed task delta row", () => {
    const parsed = TaskDeltaSchema.safeParse(baseTaskDelta());
    expect(parsed.success).toBe(true);
  });

  it("accepts a tombstone (deletedAt set)", () => {
    const parsed = TaskDeltaSchema.safeParse({
      ...baseTaskDelta(),
      deletedAt: 1_700_000_001_000,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a negative rev (rev is server-assigned, monotonic, non-negative)", () => {
    const parsed = TaskDeltaSchema.safeParse({ ...baseTaskDelta(), rev: -1 });
    expect(parsed.success).toBe(false);
  });

  it.each(DERIVED_COUNTER_FIELDS)(
    "rejects a top-level derived counter field %s (strict schema, counters never synced)",
    (counter) => {
      const parsed = TaskDeltaSchema.safeParse({
        ...baseTaskDelta(),
        [counter]: 5,
      });
      expect(parsed.success).toBe(false);
    },
  );

  it("rejects any extra unknown field (strict)", () => {
    const parsed = TaskDeltaSchema.safeParse({
      ...baseTaskDelta(),
      clientWallClock: 123,
    });
    expect(parsed.success).toBe(false);
  });

  it("has no client-supplied timestamp field — only the server `updatedAt`", () => {
    const shape = TaskDeltaSchema.shape;
    expect("clientTimestamp" in shape).toBe(false);
    expect("clientUpdatedAt" in shape).toBe(false);
    expect("clientClock" in shape).toBe(false);
    expect("updatedAt" in shape).toBe(true);
  });
});

describe("ApprovalDeltaSchema", () => {
  it("accepts a free-form status string", () => {
    const parsed = ApprovalDeltaSchema.safeParse({
      family: "approval",
      approvalId: "appr_1",
      taskId: "task_1",
      conversationId: "conv_1",
      orgId: "org_1",
      status: "some_future_status",
      rev: 1,
      deletedAt: null,
      updatedAt: 1_700_000_000_000,
      requestId: null,
      payload: {},
    });
    expect(parsed.success).toBe(true);
  });

  it("allows a null taskId (taskless approvals exist by design)", () => {
    const parsed = ApprovalDeltaSchema.safeParse({
      family: "approval",
      approvalId: "appr_1",
      taskId: null,
      conversationId: "conv_1",
      orgId: "org_1",
      status: "pending",
      rev: 0,
      deletedAt: null,
      updatedAt: 1_700_000_000_000,
      requestId: null,
      payload: {},
    });
    expect(parsed.success).toBe(true);
  });
});

describe("ScheduleDeltaSchema", () => {
  it("accepts a schedule delta scoped by employeeId", () => {
    const parsed = ScheduleDeltaSchema.safeParse({
      family: "schedule",
      scheduleId: "sched_1",
      employeeId: "emp_1",
      orgId: "org_1",
      isActive: true,
      rev: 2,
      deletedAt: null,
      updatedAt: 1_700_000_000_000,
      requestId: null,
      payload: { name: "Daily digest" },
    });
    expect(parsed.success).toBe(true);
  });
});

describe("MutableDeltaSchema (discriminated union)", () => {
  it("routes by `family`", () => {
    const parsed = MutableDeltaSchema.safeParse(baseTaskDelta());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.family).toBe("task");
    }
  });

  it("rejects an unknown family", () => {
    const parsed = MutableDeltaSchema.safeParse({
      ...baseTaskDelta(),
      family: "memory",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("GraphDeltaSchema (P7) — derived weight is NEVER synced", () => {
  function baseGraphDelta() {
    return {
      family: "graph" as const,
      kind: "relation" as const,
      entityRowId: "rel_1",
      orgId: "org_1",
      rev: 4,
      deletedAt: null,
      updatedAt: 1_700_000_000_000,
      requestId: null,
      payload: {
        relation: "works_at",
        fromEntityId: "ent_a",
        toEntityId: "ent_b",
        sourceMessageIds: ["m1", "m2"],
      },
    };
  }

  it("accepts a valid graph delta with no weight", () => {
    expect(GraphDeltaSchema.safeParse(baseGraphDelta()).success).toBe(true);
  });

  it("REJECTS a top-level `weight` field (.strict) — weight is server-derived", () => {
    const withWeight = { ...baseGraphDelta(), weight: 0.5 };
    expect(GraphDeltaSchema.safeParse(withWeight).success).toBe(false);
  });

  it("`weight` is a DERIVED_COUNTER_FIELD so stripDerivedCounters removes it from the payload", () => {
    expect(DERIVED_COUNTER_FIELDS).toContain("weight");
    const out = stripDerivedCounters({
      relation: "works_at",
      weight: 0.7,
      sourceMessageIds: ["m1"],
    });
    expect(out).toEqual({ relation: "works_at", sourceMessageIds: ["m1"] });
    expect("weight" in out).toBe(false);
  });

  it("the discriminated union routes a graph row to the graph schema", () => {
    const parsed = MutableDeltaSchema.safeParse(baseGraphDelta());
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.family).toBe("graph");
  });
});

describe("MessageInsertSchema", () => {
  it("has no rev/deletedAt — messages are insert-only", () => {
    const shape = MessageInsertSchema.shape;
    expect("rev" in shape).toBe(false);
    expect("deletedAt" in shape).toBe(false);
    expect("seq" in shape).toBe(true);
  });

  it("accepts a message insert row", () => {
    const parsed = MessageInsertSchema.safeParse({
      messageId: "m_1",
      conversationId: "conv_1",
      orgId: "org_1",
      employeeId: "emp_1",
      taskId: null,
      agentRunId: null,
      role: "assistant",
      kind: "chat",
      channel: "whatsapp",
      content: "hi",
      uiParts: [{ type: "text", text: "hi" }],
      requestId: null,
      externalMessageId: "wamid.1",
      commitSeq: null,
      seq: 4,
      createdAt: "2026-05-30T00:00:00.000Z",
      updatedAt: "2026-05-30T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("SyncCursorSchema", () => {
  it("accepts a mutable-family cursor (lastRev set, lastSeq null)", () => {
    const parsed = SyncCursorSchema.safeParse({
      scopeKey: "task:conv_1",
      lastRev: 7,
      lastSeq: null,
      updatedAt: "2026-05-30T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("derived-counter guards", () => {
  it("assertNoDerivedCounters throws when a counter is present in payload", () => {
    expect(() =>
      assertNoDerivedCounters({ approvalCount: 1 }),
    ).toThrowError(/approvalCount/);
  });

  it("assertNoDerivedCounters passes for a clean payload", () => {
    expect(() =>
      assertNoDerivedCounters({ status: "running_active" }),
    ).not.toThrow();
  });

  it("stripDerivedCounters removes counters and keeps the rest immutably", () => {
    const input = {
      status: "running_active",
      approvalCount: 2,
      pendingApprovalCount: 1,
      subTaskCount: 3,
      title: "X",
    };
    const out = stripDerivedCounters(input);
    expect(out).toEqual({ status: "running_active", title: "X" });
    // input is not mutated
    expect(input.approvalCount).toBe(2);
  });
});
