// W4 boundary unit test: the UIMessage → commit.batch-part mapping + the
// per-message commitSeq/requestId logic of `persistFinalizedAssistantMessages`,
// driven against a captured-calls fake persist sink (a fake `runMutation`).
//
// Asserts:
//   - each finalized assistant message maps to ONE part with role "assistant",
//     kind "chat", and a `<agentRunId>:<commitSeq>:message_timeline` requestId;
//   - commitSeq is monotonic (1, 2, 3) across the run;
//   - tool/reasoning parts do NOT produce a separate persist row and are not
//     included in the durable assistant `uiParts`;
//   - a multi-message stream yields one persist call per finalized message.
//
// We avoid importing `UIMessageChunk` from `ai` at the type level (the test
// runner's resolver chokes on a bare type-only `ai` import here) and instead
// type the synthetic chunks as the loose record the projector reads structurally.

import { describe, expect, it } from "vitest";
import {
  type CommitBatchPersistArgs,
  persistFinalizedAssistantMessages,
} from "./cloud-message-persistence.js";

const RUN = "run_w4_boundary";
const CONV = "conv_1";
const EMP = "emp_1";
const ORG = "org_1";

// Loose chunk shape — `persistFinalizedAssistantMessages` reads `.type` and the
// AI SDK's `readUIMessageStream` reads the part fields structurally. We cast to
// the readable's element type at the boundary so the test stays `ai`-import-free.
type Chunk = Record<string, unknown>;

function readableFromChunks(
  chunks: readonly Chunk[],
): ReadableStream<never> {
  return new ReadableStream({
    start(controller): void {
      for (const c of chunks) controller.enqueue(c as never);
      controller.close();
    },
  }) as ReadableStream<never>;
}

// A single assistant message envelope carrying one text part.
function textMessageChunks(id: string, text: string): Chunk[] {
  return [
    { type: "start", messageId: id },
    { type: "text-start", id },
    { type: "text-delta", id, delta: text },
    { type: "text-end", id },
    { type: "finish" },
  ];
}

// A message segment that ALSO carries reasoning + a tool part. Those parts
// stay ephemeral in action memory — only the final text part is durable.
function textPlusEphemeralMessageChunks(
  id: string,
  text: string,
  toolCallId: string,
): Chunk[] {
  return [
    { type: "start", messageId: id },
    { type: "reasoning-start", id: `${id}-reasoning` },
    { type: "reasoning-delta", id: `${id}-reasoning`, delta: "private" },
    { type: "reasoning-end", id: `${id}-reasoning` },
    { type: "text-start", id },
    { type: "text-delta", id, delta: text },
    { type: "text-end", id },
    { type: "tool-input-start", toolCallId, toolName: "read_file" },
    {
      type: "tool-input-available",
      toolCallId,
      toolName: "read_file",
      input: { path: "/x" },
    },
    { type: "tool-output-available", toolCallId, output: { ok: true } },
    { type: "finish" },
  ];
}

describe("persistFinalizedAssistantMessages — boundary mapping", () => {
  it("persists ONE commit.batch part per finalized message with monotonic commitSeq + correct requestId", async () => {
    // msg → msg → msg (3 finalized assistant messages in one run).
    const chunks: Chunk[] = [
      ...textMessageChunks("m1", "first"),
      ...textMessageChunks("m2", "second"),
      ...textMessageChunks("m3", "third"),
    ];

    const calls: CommitBatchPersistArgs[] = [];
    const result = await persistFinalizedAssistantMessages({
      stream: readableFromChunks(chunks),
      agentRunId: RUN,
      conversationId: CONV,
      employeeId: EMP,
      orgId: ORG,
      persist: async (args) => {
        calls.push(args);
      },
    });

    expect(result.persistedCount).toBe(3);
    expect(calls).toHaveLength(3);

    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i]!;
      const seq = i + 1;
      expect(call.commitSeq).toBe(seq);
      expect(call.requestId).toBe(`${RUN}:${seq}:message_timeline`);
      expect(call.agentRunId).toBe(RUN);
      expect(call.conversationId).toBe(CONV);
      expect(call.employeeId).toBe(EMP);
      expect(call.orgId).toBe(ORG);
      expect(call.parts).toHaveLength(1);
      const part = call.parts[0]!;
      expect(part.role).toBe("assistant");
      expect(part.kind).toBe("chat");
      expect(Array.isArray(part.uiParts)).toBe(true);
    }
    // commitSeq strictly increasing across boundaries.
    expect(calls.map((c) => c.commitSeq)).toEqual([1, 2, 3]);
  });

  it("does NOT persist tool/reasoning parts", async () => {
    const chunks = textPlusEphemeralMessageChunks("m1", "hello", "tc1");

    const calls: CommitBatchPersistArgs[] = [];
    const result = await persistFinalizedAssistantMessages({
      stream: readableFromChunks(chunks),
      agentRunId: RUN,
      conversationId: CONV,
      employeeId: EMP,
      orgId: ORG,
      persist: async (args) => {
        calls.push(args);
      },
    });

    // Exactly ONE persist call for the single message boundary. Tool/reasoning
    // details are omitted from the durable assistant parts.
    expect(result.persistedCount).toBe(1);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.parts).toHaveLength(1);
    expect(call.parts[0]!.role).toBe("assistant");
    expect(call.parts[0]!.kind).toBe("chat");
    expect(call.parts[0]!.uiParts).toHaveLength(1);
    expect((call.parts[0]!.uiParts[0] as { type?: unknown }).type).toBe(
      "text",
    );
  });

  it("threads taskId into the persist payload when supplied", async () => {
    const calls: CommitBatchPersistArgs[] = [];
    await persistFinalizedAssistantMessages({
      stream: readableFromChunks(textMessageChunks("m1", "x")),
      agentRunId: RUN,
      conversationId: CONV,
      employeeId: EMP,
      orgId: ORG,
      taskId: "task_1",
      persist: async (args) => {
        calls.push(args);
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.taskId).toBe("task_1");
  });

  it("rejects when a boundary persist fails", async () => {
    const error = new Error("convex write failed");
    const observed: unknown[] = [];
    await expect(
      persistFinalizedAssistantMessages({
        stream: readableFromChunks(textMessageChunks("m1", "x")),
        agentRunId: RUN,
        conversationId: CONV,
        employeeId: EMP,
        orgId: ORG,
        persist: async () => {
          throw error;
        },
        onError: (cause) => observed.push(cause),
      }),
    ).rejects.toThrow("convex write failed");
    expect(observed).toContain(error);
  });
});
