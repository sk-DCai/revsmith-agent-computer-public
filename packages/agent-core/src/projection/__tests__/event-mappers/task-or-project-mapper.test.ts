import { AgentRunEventSchema } from "@revsmith/capability-protocol";
import { describe, expect, it } from "vitest";
import { mapTaskOrProjectEvent } from "../../event-mappers/task-or-project-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  taskId: "task-1",
  agentRunId: "run-1",
  workflowRunId: "wfr-1",
};

const ctxNoTask: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
};

const runStartedEvent = AgentRunEventSchema.parse({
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

const runCompletedEvent = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "run.completed",
  payload: { durationMs: 1234, finalMessageCount: 7 },
});

const runFailedEvent = AgentRunEventSchema.parse({
  eventId: "evt-3",
  agentRunId: "run-1",
  seq: 3,
  createdAt: "2026-05-26T00:00:02.000Z",
  source: "harness",
  type: "run.failed",
  payload: {
    error: {
      kind: "programmer_error",
      message: "boom",
    },
  },
});

const runCancelledEvent = AgentRunEventSchema.parse({
  eventId: "evt-4",
  agentRunId: "run-1",
  seq: 4,
  createdAt: "2026-05-26T00:00:03.000Z",
  source: "harness",
  type: "run.cancelled",
  payload: { reason: "user_aborted" },
});

const unrelatedEvent = AgentRunEventSchema.parse({
  eventId: "evt-x",
  agentRunId: "run-1",
  seq: 5,
  createdAt: "2026-05-26T00:00:04.000Z",
  source: "harness",
  type: "todos.updated",
  payload: { todos: [] },
});

describe("mapTaskOrProjectEvent", () => {
  it("returns null when event is not a run.* lifecycle event", () => {
    expect(mapTaskOrProjectEvent(unrelatedEvent, ctx)).toBeNull();
  });

  it("returns null when context has no taskId", () => {
    expect(mapTaskOrProjectEvent(runStartedEvent, ctxNoTask)).toBeNull();
  });

  it("maps run.started → running_active", () => {
    expect(mapTaskOrProjectEvent(runStartedEvent, ctx)).toEqual({
      eventType: "run.started",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      workflowRunId: "wfr-1",
      status: "running_active",
    });
  });

  it("maps run.completed → completed with durationMs and finalMessageCount", () => {
    expect(mapTaskOrProjectEvent(runCompletedEvent, ctx)).toEqual({
      eventType: "run.completed",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      workflowRunId: "wfr-1",
      status: "completed",
      durationMs: 1234,
      finalMessageCount: 7,
    });
  });

  it("maps run.failed → failed with errorMessage extracted from harness error", () => {
    expect(mapTaskOrProjectEvent(runFailedEvent, ctx)).toEqual({
      eventType: "run.failed",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      workflowRunId: "wfr-1",
      status: "failed",
      errorMessage: "boom",
    });
  });

  it("maps run.cancelled → cancelled with cancelReason", () => {
    expect(mapTaskOrProjectEvent(runCancelledEvent, ctx)).toEqual({
      eventType: "run.cancelled",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      workflowRunId: "wfr-1",
      status: "cancelled",
      cancelReason: "user_aborted",
    });
  });
});
