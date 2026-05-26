import { AgentRunEventSchema } from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import { mapDeliveryOutboxEvent } from "../../event-mappers/delivery-outbox-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  agentRunId: "run-1",
};

const assistantMessageCreated = AgentRunEventSchema.parse({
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

const userMessageCreated = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "message.created",
  payload: {
    messageId: "msg-2",
    role: "user",
    createdAt: "2026-05-26T00:00:00.000Z",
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

describe("mapDeliveryOutboxEvent", () => {
  it("returns null for non-message events", () => {
    expect(mapDeliveryOutboxEvent(unrelated, ctx)).toBeNull();
  });

  it("returns null for non-assistant roles", () => {
    expect(mapDeliveryOutboxEvent(userMessageCreated, ctx)).toBeNull();
  });

  it("returns null when conversationId missing", () => {
    const ctxNoConv: ProjectionContext = {
      orgId: "org-1",
      employeeId: "emp-1",
      agentRunId: "run-1",
    };
    expect(mapDeliveryOutboxEvent(assistantMessageCreated, ctxNoConv)).toBeNull();
  });

  it("returns null for assistant message without markdown body (Chunk 9 will supply body)", () => {
    expect(mapDeliveryOutboxEvent(assistantMessageCreated, ctx)).toBeNull();
  });
});
