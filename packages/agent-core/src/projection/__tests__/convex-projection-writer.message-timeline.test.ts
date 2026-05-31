// P2 — `writeMessageTimeline` commit-batch mapping unit test.
//
// Per the P2 doc Test plan (agent-core): a batch maps to the correct
// `internalPersistBatch` args with the right idempotency key; re-apply is a
// no-op at the mapper level (same key → same dedupe arg).
//
// W0-deps: agent-core no longer imports `@revsmith/convex` — the writer takes
// the `internal.*` mutation refs as injected opaque values. We construct it with
// a string sentinel for `messagesInternalPersistBatch` and assert the writer
// forwarded that exact ref to the injected `runMutation`.

import { describe, expect, it } from "vitest";
import {
  createConvexProjectionWriter,
  type ProjectionMutationRefs,
} from "../convex-projection-writer.js";
import type { MessageTimelineInput } from "../event-mappers/family-inputs.js";
import {
  buildIdempotencyKey,
  type IdempotencyKey,
} from "../projection-writer-port.js";

// Distinct string sentinels stand in for the opaque `internal.*` refs the app
// layer injects in production. Only `messagesInternalPersistBatch` is exercised
// here; the rest must be present to satisfy the `ProjectionMutationRefs` shape.
const PERSIST_BATCH_REF = "ref:messages.internalPersistBatch";
const REFS: ProjectionMutationRefs = {
  messagesInternalPersistBatch: PERSIST_BATCH_REF,
  tasksInternalCreateForAgent: "ref:tasks.internalCreateForAgent",
  tasksInternalUpdateProjection: "ref:tasks.internalUpdateProjection",
  artifactsInternalCreatePreview: "ref:artifacts.internalCreatePreview",
  approvalsInternalRequestFromWorkflow:
    "ref:approvals.internalRequestFromWorkflow",
  outboxInternalEnqueue: "ref:outbox.internalEnqueue",
  memoryInternalCreate: "ref:memory.internalCreate",
  memoryInternalUpdate: "ref:memory.internalUpdate",
  memoryInternalSupersede: "ref:memory.internalSupersede",
  memoryInternalPin: "ref:memory.internalPin",
  memoryInternalUnpin: "ref:memory.internalUnpin",
  memoryInternalRemove: "ref:memory.internalRemove",
};

function key(agentRunId: string, commitSeq: number): IdempotencyKey {
  const built = buildIdempotencyKey({
    agentRunId,
    seq: commitSeq,
    itemKind: "message_timeline",
  });
  if (built === null) throw new Error("key too long");
  return built;
}

function commitBatchInput(): MessageTimelineInput {
  return {
    eventType: "commit.batch",
    orgId: "org:conv_1",
    employeeId: "emp_1",
    conversationId: "conv_1",
    // `messageId` is required by the schema but unused on the batch path; it
    // carries the lead part-group's id for diagnostics.
    messageId: "assistant:run_1:1",
    role: "assistant",
    kind: "chat",
    agentRunId: "run_1",
    commitSeq: 1,
    parts: [
      {
        messageId: "assistant:run_1:tool",
        role: "assistant",
        kind: "tool",
        uiParts: [
          { type: "tool-send_email", state: "output-available", output: "ok" },
        ],
      },
      {
        messageId: "assistant:run_1:text",
        role: "assistant",
        kind: "chat",
        uiParts: [{ type: "text", text: "done" }],
      },
    ],
  };
}

describe("writeMessageTimeline — commit batch (P2)", () => {
  it("maps a batch to internalPersistBatch args with the idempotency key", async () => {
    const calls: Array<{ ref: unknown; args: Record<string, unknown> }> = [];
    const writer = createConvexProjectionWriter({
      runMutation: async (ref, args) => {
        calls.push({ ref, args: args as Record<string, unknown> });
        return [];
      },
      mutationRefs: REFS,
    });

    const idempotencyKey = key("run_1", 1);
    const result = await writer.writeMessageTimeline(
      commitBatchInput(),
      idempotencyKey,
    );

    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    // The writer forwarded the injected persist-batch ref.
    expect(calls[0]!.ref).toBe(PERSIST_BATCH_REF);
    const args = calls[0]!.args;
    expect(args.conversationId).toBe("conv_1");
    expect(args.employeeId).toBe("emp_1");
    expect(args.agentRunId).toBe("run_1");
    expect(args.commitSeq).toBe(1);
    // The idempotency key is threaded as the batch requestId.
    expect(args.requestId).toBe("run_1:1:message_timeline");
    const parts = args.parts as ReadonlyArray<{ messageId: string }>;
    expect(parts.length).toBe(2);
    expect(parts.map((p) => p.messageId)).toEqual([
      "assistant:run_1:tool",
      "assistant:run_1:text",
    ]);
  });

  it("re-apply uses the same dedupe key (mapper-level no-op)", async () => {
    const requestIds: unknown[] = [];
    const writer = createConvexProjectionWriter({
      runMutation: async (_ref, args) => {
        requestIds.push((args as Record<string, unknown>).requestId);
        return [];
      },
      mutationRefs: REFS,
    });

    const idempotencyKey = key("run_1", 1);
    await writer.writeMessageTimeline(commitBatchInput(), idempotencyKey);
    await writer.writeMessageTimeline(commitBatchInput(), idempotencyKey);

    // Both applies carry the identical dedupe key — Convex collapses the
    // second to a no-op via the per-row requestId.
    expect(requestIds).toEqual([
      "run_1:1:message_timeline",
      "run_1:1:message_timeline",
    ]);
  });

  it("rejects a commit.batch missing agentRunId/commitSeq/parts", async () => {
    const writer = createConvexProjectionWriter({
      runMutation: async () => {
        throw new Error("should not be called");
      },
      mutationRefs: REFS,
    });
    const result = await writer.writeMessageTimeline(
      {
        eventType: "commit.batch",
        orgId: "org_1",
        employeeId: "emp_1",
        conversationId: "conv_1",
        messageId: "m1",
        role: "assistant",
        kind: "chat",
        // no agentRunId / commitSeq / parts
      },
      key("run_1", 1),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });
});
