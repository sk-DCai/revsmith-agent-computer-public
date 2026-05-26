import {
  createInMemoryProjectionQueue,
  type ProjectionFlushHandler,
  type ProjectionQueueItem,
  type ProjectionQueuePort,
} from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import type { ProjectionContext } from "../../projection/projection-writer-port.js";
import type { ArtifactDraft } from "../artifact-draft.js";
import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
  ArtifactPromotionPolicy,
} from "../artifact-promotion-policy.js";
import { createManualOnlyPolicy } from "../policies/manual-only.js";
import { createNeverPromotePolicy } from "../policies/never.js";
import {
  handleArtifactPromotion,
  type ArtifactPromotionCandidateEvent,
} from "../promotion-handler.js";

const context: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  workflowRunId: "wfr-1",
};

const baseCandidate: ArtifactPromotionEvaluationInput = {
  resultRefId: "ref-1",
  mimeType: "application/pdf",
  sizeBytes: 12_345,
  sourceToolName: "csv_export",
  isUserFacing: true,
  explicitPromote: true,
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  taskId: "task-1",
  toolCallId: "tc-7",
};

const baseEvent: ArtifactPromotionCandidateEvent = {
  candidate: baseCandidate,
  createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
};

// Mirror the task-promotion test fake: shim the neverthrow `Ok` shape
// without taking a runtime dep on neverthrow. The harness queue only
// calls `.isErr()` on the handler result.
const HANDLER_OK = {
  value: undefined,
  isOk(): boolean {
    return true;
  },
  isErr(): boolean {
    return false;
  },
} as unknown as Awaited<ReturnType<ProjectionFlushHandler>>;

async function drainQueue(
  queue: ProjectionQueuePort,
): Promise<ProjectionQueueItem[]> {
  const collected: ProjectionQueueItem[] = [];
  const handler: ProjectionFlushHandler = async (batch) => {
    for (const item of batch) {
      collected.push(item);
    }
    return HANDLER_OK;
  };
  await queue.flush(handler, { maxBatch: 100 });
  return collected;
}

describe("handleArtifactPromotion", () => {
  it("enqueues an artifact_metadata item and returns promoted on explicitPromote", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const result = await handleArtifactPromotion({
      event: baseEvent,
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("promoted");
    if (result.value.outcome !== "promoted") return;
    expect(result.value.artifactDraft.mimeType).toBe("application/pdf");
    expect(result.value.artifactDraft.sourceTool).toBe("csv_export");
    expect(result.value.artifactDraft.status).toBe("draft");
    expect(result.value.artifactDraft.provenance.resultRefId).toBe("ref-1");
    expect(result.value.idempotencyKey.startsWith("run-1:")).toBe(true);
    expect(result.value.idempotencyKey.endsWith(":artifact_metadata")).toBe(
      true,
    );

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.itemKind).toBe("artifact_metadata");
    expect(item.agentRunId).toBe("run-1");
    expect(item.idempotencyKey).toBe(result.value.idempotencyKey);
    expect(item.payload).toMatchObject({
      mimeType: "application/pdf",
      sourceTool: "csv_export",
      status: "draft",
    });
  });

  it("returns skipped and does not enqueue when explicitPromote is false", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const result = await handleArtifactPromotion({
      event: {
        ...baseEvent,
        candidate: { ...baseCandidate, explicitPromote: false },
      },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("skipped");
    if (result.value.outcome !== "skipped") return;
    expect(result.value.reason).toMatch(/explicitPromote/);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(0);
  });

  it("returns skipped via never-promote policy without enqueuing", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createNeverPromotePolicy();

    const result = await handleArtifactPromotion({
      event: baseEvent,
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("skipped");
    const items = await drainQueue(queue);
    expect(items).toHaveLength(0);
  });

  it("is idempotent on (agentRunId, toolCallId, resultRefId)", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const first = await handleArtifactPromotion({
      event: baseEvent,
      policy,
      queue,
      context,
    });
    const second = await handleArtifactPromotion({
      event: baseEvent,
      policy,
      queue,
      context,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "promoted" ||
      second.value.outcome !== "promoted"
    )
      return;
    expect(first.value.idempotencyKey).toBe(second.value.idempotencyKey);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
  });

  it("derives a stable seq from resultRefId alone when toolCallId is absent", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();
    const candidate: ArtifactPromotionEvaluationInput = {
      ...baseCandidate,
      toolCallId: undefined,
    };

    const first = await handleArtifactPromotion({
      event: { ...baseEvent, candidate },
      policy,
      queue,
      context,
    });
    const second = await handleArtifactPromotion({
      event: { ...baseEvent, candidate },
      policy,
      queue,
      context,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "promoted" ||
      second.value.outcome !== "promoted"
    )
      return;
    expect(first.value.idempotencyKey).toBe(second.value.idempotencyKey);
  });

  it("derives a different seq when toolCallId differs but resultRefId matches", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const first = await handleArtifactPromotion({
      event: {
        ...baseEvent,
        candidate: { ...baseCandidate, toolCallId: "tc-A" },
      },
      policy,
      queue,
      context,
    });
    const second = await handleArtifactPromotion({
      event: {
        ...baseEvent,
        candidate: { ...baseCandidate, toolCallId: "tc-B" },
      },
      policy,
      queue,
      context,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "promoted" ||
      second.value.outcome !== "promoted"
    )
      return;
    expect(first.value.idempotencyKey).not.toBe(second.value.idempotencyKey);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(2);
  });

  it("rejects an event whose candidate identity does not match the context", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const result = await handleArtifactPromotion({
      event: {
        ...baseEvent,
        candidate: { ...baseCandidate, orgId: "org-2" },
      },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("rejects a malformed event payload via Zod boundary parse", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();

    const result = await handleArtifactPromotion({
      event: { not: "an event" },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("surfaces a validation error when the policy produces an invalid draft", async () => {
    const queue = createInMemoryProjectionQueue();
    const badPolicy: ArtifactPromotionPolicy = {
      evaluate(): ArtifactPromotionDecision {
        // Empty title violates the bounds. Cast through unknown to
        // exercise the boundary re-parse safety net.
        return {
          kind: "promote",
          draft: { title: "" } as unknown as ArtifactDraft,
        };
      },
    };

    const result = await handleArtifactPromotion({
      event: baseEvent,
      policy: badPolicy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("surfaces an internal error when the policy throws", async () => {
    const queue = createInMemoryProjectionQueue();
    const explodingPolicy: ArtifactPromotionPolicy = {
      evaluate(): ArtifactPromotionDecision {
        throw new Error("boom");
      },
    };

    const result = await handleArtifactPromotion({
      event: baseEvent,
      policy: explodingPolicy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("internal");
    expect(result.error.message).toContain("boom");
  });

  it("uses idFactory when provided", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createManualOnlyPolicy();
    let calls = 0;
    const idFactory = () => {
      calls += 1;
      return `custom-id-${calls}`;
    };

    const result = await handleArtifactPromotion({
      event: baseEvent,
      policy,
      queue,
      context,
      idFactory,
    });
    expect(result.ok).toBe(true);
    expect(calls).toBe(1);

    const items = await drainQueue(queue);
    expect(items[0]?.itemId).toBe("custom-id-1");
  });
});
