import { AgentRunEventSchema } from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import { mapArtifactMetadataEvent } from "../../event-mappers/artifact-metadata-mapper.js";
import type { ProjectionContext } from "../../projection-writer-port.js";

const ctx: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  agentRunId: "run-1",
};

const artifactCreated = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "artifact.created",
  payload: { artifactId: "art-1", kind: "markdown", preview: "summary" },
});

const artifactUpdated = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:01.000Z",
  source: "harness",
  type: "artifact.updated",
  payload: { artifactId: "art-1", revision: 2 },
});

const artifactCompleted = AgentRunEventSchema.parse({
  eventId: "evt-3",
  agentRunId: "run-1",
  seq: 3,
  createdAt: "2026-05-26T00:00:02.000Z",
  source: "harness",
  type: "artifact.completed",
  payload: { artifactId: "art-1" },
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

describe("mapArtifactMetadataEvent", () => {
  it("returns null for non-artifact events", () => {
    expect(mapArtifactMetadataEvent(unrelated, ctx)).toBeNull();
  });

  it("maps artifact.created → status=draft with summary from preview", () => {
    expect(mapArtifactMetadataEvent(artifactCreated, ctx)).toEqual({
      eventType: "artifact.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      artifactId: "art-1",
      status: "draft",
      kind: "markdown",
      summary: "summary",
    });
  });

  it("maps artifact.updated → status=streaming with revision and kind=unknown fallback", () => {
    expect(mapArtifactMetadataEvent(artifactUpdated, ctx)).toEqual({
      eventType: "artifact.updated",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      artifactId: "art-1",
      status: "streaming",
      kind: "unknown",
      revision: 2,
    });
  });

  it("maps artifact.completed → status=complete", () => {
    expect(mapArtifactMetadataEvent(artifactCompleted, ctx)).toEqual({
      eventType: "artifact.completed",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      artifactId: "art-1",
      status: "complete",
      kind: "unknown",
    });
  });
});
