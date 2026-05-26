import { AgentRunEventSchema } from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import { mapApprovalOrInterruptEvent } from "../../event-mappers/approval-or-interrupt-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  taskId: "task-1",
  agentRunId: "run-1",
};

const approvalRequested = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "approval.requested",
  payload: {
    interruptId: "int-1",
    approvalRef: "shell.write",
    summary: "Write to /etc/passwd",
  },
});

const approvalResolved = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "approval.resolved",
  payload: {
    interruptId: "int-1",
    decision: "allow",
    actor: { id: "user-1" },
  },
});

const interruptCreated = AgentRunEventSchema.parse({
  eventId: "evt-3",
  agentRunId: "run-1",
  seq: 3,
  createdAt: "2026-05-26T00:00:02.000Z",
  source: "harness",
  type: "interrupt.created",
  payload: {
    interruptId: "int-2",
    kind: "user_input",
    hookToken: "hook-abc",
    displaySafePayload: { question: "ok?" },
  },
});

const interruptResumed = AgentRunEventSchema.parse({
  eventId: "evt-4",
  agentRunId: "run-1",
  seq: 4,
  createdAt: "2026-05-26T00:00:03.000Z",
  source: "harness",
  type: "interrupt.resumed",
  payload: {
    interruptId: "int-2",
    idempotencyKey: "ik-1",
  },
});

const unrelated = AgentRunEventSchema.parse({
  eventId: "evt-x",
  agentRunId: "run-1",
  seq: 9,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "todos.updated",
  payload: { todos: [] },
});

describe("mapApprovalOrInterruptEvent", () => {
  it("returns null for non-approval/interrupt events", () => {
    expect(mapApprovalOrInterruptEvent(unrelated, ctx)).toBeNull();
  });

  it("maps approval.requested with degraded hookToken fallback to interruptId", () => {
    expect(mapApprovalOrInterruptEvent(approvalRequested, ctx)).toEqual({
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      interruptId: "int-1",
      approvalRef: "shell.write",
      summary: "Write to /etc/passwd",
      hookToken: "int-1",
    });
  });

  it("maps approval.resolved with decision and actorId", () => {
    expect(mapApprovalOrInterruptEvent(approvalResolved, ctx)).toEqual({
      eventType: "approval.resolved",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      interruptId: "int-1",
      decision: "allow",
      actorId: "user-1",
    });
  });

  it("maps interrupt.created with kind and hookToken", () => {
    expect(mapApprovalOrInterruptEvent(interruptCreated, ctx)).toEqual({
      eventType: "interrupt.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      interruptId: "int-2",
      interruptKind: "user_input",
      hookToken: "hook-abc",
    });
  });

  it("maps interrupt.resumed with interruptId only", () => {
    expect(mapApprovalOrInterruptEvent(interruptResumed, ctx)).toEqual({
      eventType: "interrupt.resumed",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      interruptId: "int-2",
    });
  });
});
