import { describe, expect, it } from "vitest";
import {
  mapResultRefPromotedToArtifactCandidate,
  type ResultRefPromotionMetadata,
} from "../event-mappers/result-ref-promotion-mapper.js";
import { ArtifactPromotionCandidateEventSchema } from "../../artifact-promotion/promotion-handler.js";
import type { ProjectionContext } from "../projection-writer-port.js";

const baseContext: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  taskId: "task-1",
};

const baseMeta: ResultRefPromotionMetadata = {
  mimeType: "image/png",
  sizeBytes: 1024,
  sourceToolName: "render_chart",
  isUserFacing: true,
  explicitPromote: false,
  toolCallId: "tc-7",
};

const basePayload = {
  refId: "ref-1",
  fromKind: "local_state",
  toKind: "convex_storage",
};

describe("mapResultRefPromotedToArtifactCandidate", () => {
  it("maps a complete payload + metadata into a candidate event", () => {
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: basePayload,
      metadata: baseMeta,
      context: baseContext,
      createdAt: 1_700_000_000_000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const parsed = ArtifactPromotionCandidateEventSchema.safeParse(
      result.value,
    );
    expect(parsed.success).toBe(true);

    expect(result.value.candidate.resultRefId).toBe("ref-1");
    expect(result.value.candidate.orgId).toBe("org-1");
    expect(result.value.candidate.agentRunId).toBe("run-1");
    expect(result.value.candidate.toolCallId).toBe("tc-7");
    expect(result.value.createdAt).toBe(1_700_000_000_000);
  });

  it("defaults createdAt to Date.now() when not supplied", () => {
    const before = Date.now();
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: basePayload,
      metadata: baseMeta,
      context: baseContext,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.createdAt).toBeGreaterThanOrEqual(before);
    expect(result.value.createdAt).toBeLessThanOrEqual(Date.now());
  });

  it("rejects an empty refId in the payload", () => {
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: { ...basePayload, refId: "" },
      metadata: baseMeta,
      context: baseContext,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_payload");
  });

  it("rejects whitespace-only sourceToolName in the metadata", () => {
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: basePayload,
      metadata: { ...baseMeta, sourceToolName: "   " },
      context: baseContext,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_metadata");
  });

  it("rejects negative sizeBytes in the metadata", () => {
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: basePayload,
      metadata: { ...baseMeta, sizeBytes: -1 },
      context: baseContext,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("invalid_metadata");
  });

  it("forwards the optional toolCallId", () => {
    const noToolCall: ResultRefPromotionMetadata = {
      ...baseMeta,
      toolCallId: undefined,
    };
    const result = mapResultRefPromotedToArtifactCandidate({
      payload: basePayload,
      metadata: noToolCall,
      context: baseContext,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidate.toolCallId).toBeUndefined();
  });
});
