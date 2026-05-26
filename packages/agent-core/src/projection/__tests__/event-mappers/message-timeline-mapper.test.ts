import { AgentRunEventSchema } from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import { mapMessageTimelineEvent } from "../../event-mappers/message-timeline-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const baseContext: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  agentRunId: "run-1",
};

const messageCreatedEvent = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "message.created",
  payload: {
    messageId: "msg-1",
    role: "assistant",
    createdAt: "2026-05-26T00:00:00.000Z",
  },
});

const messageUpdatedEvent = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "message.updated",
  payload: { messageId: "msg-1", revision: 3 },
});

const todosUpdatedEvent = AgentRunEventSchema.parse({
  eventId: "evt-x",
  agentRunId: "run-1",
  seq: 5,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "todos.updated",
  payload: { todos: [] },
});

describe("mapMessageTimelineEvent", () => {
  it("returns null for non-message events", () => {
    expect(mapMessageTimelineEvent(todosUpdatedEvent, baseContext)).toBeNull();
  });

  it("returns null when conversationId is missing", () => {
    const ctx: ProjectionContext = {
      orgId: "org-1",
      employeeId: "emp-1",
      agentRunId: "run-1",
    };
    expect(mapMessageTimelineEvent(messageCreatedEvent, ctx)).toBeNull();
  });

  it("maps message.created to MessageTimelineInput with kind=chat default", () => {
    const result = mapMessageTimelineEvent(messageCreatedEvent, baseContext);
    expect(result).not.toBeNull();
    expect(result).toEqual({
      eventType: "message.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      role: "assistant",
      kind: "chat",
      createdAt: "2026-05-26T00:00:00.000Z",
    });
  });

  it("maps message.updated using revision and default role=assistant", () => {
    const result = mapMessageTimelineEvent(messageUpdatedEvent, baseContext);
    expect(result).toEqual({
      eventType: "message.updated",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      role: "assistant",
      kind: "chat",
      revision: 3,
    });
  });
});
