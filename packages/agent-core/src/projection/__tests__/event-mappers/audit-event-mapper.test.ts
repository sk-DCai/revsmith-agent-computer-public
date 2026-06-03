import { AgentRunEventSchema } from "@revsmith/capability-protocol";
import { describe, expect, it } from "vitest";
import { mapAuditEvent } from "../../event-mappers/audit-event-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  taskId: "task-1",
  agentRunId: "run-1",
  workflowRunId: "wfr-1",
};

const runStarted = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "run.started",
  payload: {
    config: {
      agentRunId: "run-1",
      agentThreadId: "thr-1",
      actor: { kind: "user", id: "user-1", orgId: "org-1" },
      model: { provider: "anthropic", modelId: "sonnet-4" },
      runtimeLocation: "desktop_agent_host",
      createdAt: "2026-05-26T00:00:00.000Z",
    },
  },
});

const runCompleted = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "run.completed",
  payload: { durationMs: 1000, finalMessageCount: 3 },
});

const runFailed = AgentRunEventSchema.parse({
  eventId: "evt-3",
  agentRunId: "run-1",
  seq: 3,
  createdAt: "2026-05-26T00:00:02.000Z",
  source: "harness",
  type: "run.failed",
  payload: {
    error: { kind: "programmer_error", message: "boom" },
  },
});

const runCancelled = AgentRunEventSchema.parse({
  eventId: "evt-4",
  agentRunId: "run-1",
  seq: 4,
  createdAt: "2026-05-26T00:00:03.000Z",
  source: "harness",
  type: "run.cancelled",
  payload: { reason: "timeout" },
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

describe("mapAuditEvent", () => {
  it("returns null for non-run.* events", () => {
    expect(mapAuditEvent(unrelated, ctx)).toBeNull();
  });

  it("maps run.started with reason='run started'", () => {
    expect(mapAuditEvent(runStarted, ctx)).toEqual({
      eventType: "run.started",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      agentRunId: "run-1",
      workflowRunId: "wfr-1",
      reason: "run started",
    });
  });

  it("maps run.completed with durationMs / finalMessageCount", () => {
    expect(mapAuditEvent(runCompleted, ctx)).toEqual({
      eventType: "run.completed",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      agentRunId: "run-1",
      workflowRunId: "wfr-1",
      reason: "run completed",
      durationMs: 1000,
      finalMessageCount: 3,
    });
  });

  it("maps run.failed with reason='run failed: <message>'", () => {
    const result = mapAuditEvent(runFailed, ctx);
    expect(result?.reason).toBe("run failed: boom");
  });

  it("maps run.cancelled with reason including cancel reason", () => {
    const result = mapAuditEvent(runCancelled, ctx);
    expect(result?.reason).toBe("run cancelled (timeout)");
  });
});
