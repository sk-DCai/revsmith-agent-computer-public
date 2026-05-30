// P2 — `writeMessageTimeline` commit-batch mapping unit test.
//
// Per the P2 doc Test plan (agent-core): a batch maps to the correct
// `internalPersistBatch` args with the right idempotency key; re-apply is a
// no-op at the mapper level (same key → same dedupe arg).

import { describe, expect, it, vi } from "vitest";

// `convex-projection-writer.ts` imports the generated `@revsmith/convex` API
// for runtime `internal.*` mutation references. That generated module is not
// resolvable in agent-core's unit-test environment (it lives in the convex
// package's deployment build), so we mock it with a structural stand-in. The
// writer only reads `internal.messages.internalPersistBatch` as an opaque
// reference and forwards it to the injected `runMutation`, so the stand-in's
// identity is all that matters.
vi.mock("@revsmith/convex", () => ({
  api: {},
  internal: {
    messages: { internalPersistBatch: "internal.messages.internalPersistBatch" },
    tasks: {
      internalCreateForAgent: "internal.tasks.internalCreateForAgent",
      internalUpdateProjection: "internal.tasks.internalUpdateProjection",
    },
    artifacts: {
      internalCreatePreview: "internal.artifacts.internalCreatePreview",
    },
    approvals: {
      internalRequestFromWorkflow:
        "internal.approvals.internalRequestFromWorkflow",
    },
    outbox: { internalEnqueue: "internal.outbox.internalEnqueue" },
  },
}));

const { createConvexProjectionWriter } = await import(
  "../convex-projection-writer.js"
);
const { buildIdempotencyKey } = await import("../projection-writer-port.js");
type MessageTimelineInput =
  import("../event-mappers/family-inputs.js").MessageTimelineInput;
type IdempotencyKey = import("../projection-writer-port.js").IdempotencyKey;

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
    });

    const idempotencyKey = key("run_1", 1);
    const result = await writer.writeMessageTimeline(
      commitBatchInput(),
      idempotencyKey,
    );

    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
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
