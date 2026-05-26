import { AgentRunEventSchema } from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import { mapResultRefMetadataEvent } from "../../event-mappers/result-ref-metadata-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  taskId: "task-1",
  agentRunId: "run-1",
};

const refCreated = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "result-ref.created",
  payload: {
    refId: "ref-1",
    storage: { kind: "local_state" },
    previewBytes: 1024,
  },
});

const refPromoted = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "result-ref.promoted",
  payload: {
    refId: "ref-1",
    fromKind: "shell_stdout",
    toKind: "generated_file",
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

describe("mapResultRefMetadataEvent", () => {
  it("returns null for non-result-ref events", () => {
    expect(mapResultRefMetadataEvent(unrelated, ctx)).toBeNull();
  });

  it("maps result-ref.created to ResultRefMetadataInput", () => {
    expect(mapResultRefMetadataEvent(refCreated, ctx)).toEqual({
      eventType: "result-ref.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      refId: "ref-1",
      storageKind: "local_state",
      previewBytes: 1024,
    });
  });

  it("maps result-ref.promoted with from/to kinds and default storage", () => {
    expect(mapResultRefMetadataEvent(refPromoted, ctx)).toEqual({
      eventType: "result-ref.promoted",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      refId: "ref-1",
      storageKind: "local_state",
      fromKind: "shell_stdout",
      toKind: "generated_file",
    });
  });
});
