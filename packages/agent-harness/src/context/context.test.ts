import { describe, expect, it, vi } from "vitest";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import { assembleContext } from "./assemble-context.js";
import { type HarnessMessage, preserveToolPairs } from "./preserve-tool-pairs.js";

const RUN_ID = AgentRunIdSchema.parse("run_ctx_1");

describe("preserveToolPairs", () => {
  it("removes orphan tool messages without a preceding assistant call", () => {
    const messages: HarnessMessage[] = [
      { id: "m1", role: "user", content: "hi" },
      { id: "m2", role: "tool", toolCallId: "call_orphan", content: "boom" },
      { id: "m3", role: "assistant", content: "answer" },
    ];
    const result = preserveToolPairs(messages);
    expect(result.map((m) => m.id)).toEqual(["m1", "m3"]);
  });

  it("keeps a matching call+result pair in order", () => {
    const messages: HarnessMessage[] = [
      { id: "m1", role: "user", content: "hi" },
      {
        id: "m2",
        role: "assistant",
        toolCalls: [{ toolCallId: "c1", toolName: "search" }],
        content: "calling search",
      },
      { id: "m3", role: "tool", toolCallId: "c1", content: "search result" },
      { id: "m4", role: "assistant", content: "done" },
    ];
    const result = preserveToolPairs(messages);
    expect(result.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("keeps assistant messages with unresolved calls intact (no pruning)", () => {
    const messages: HarnessMessage[] = [
      {
        id: "m1",
        role: "assistant",
        toolCalls: [{ toolCallId: "c1", toolName: "search" }],
        content: "calling search",
      },
      // no matching tool result
    ];
    const result = preserveToolPairs(messages);
    expect(result.map((m) => m.id)).toEqual(["m1"]);
  });

  it("does not mutate the input array", () => {
    const messages: HarnessMessage[] = [
      { id: "m1", role: "user", content: "hi" },
      { id: "m2", role: "tool", toolCallId: "orphan", content: "x" },
    ];
    const snapshot = JSON.stringify(messages);
    preserveToolPairs(messages);
    expect(JSON.stringify(messages)).toBe(snapshot);
  });
});

describe("assembleContext", () => {
  it("returns validation_error on bad input", async () => {
    const result = await assembleContext({ wrong: "shape" });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("passthrough when no hooks are provided", async () => {
    const input = {
      agentRunId: RUN_ID,
      messages: [{ id: "m1" }, { id: "m2" }],
    };
    const result = await assembleContext(input);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.messages).toEqual(input.messages);
      expect(result.value.droppedMessageCount).toBe(0);
      expect(result.value.droppedByteCount).toBe(0);
      expect(result.value.historyOffloaded).toBe(false);
    }
  });

  it("invokes compactMessages with the input messages and limits", async () => {
    const compactMessages = vi.fn(
      (
        msgs: ReadonlyArray<unknown>,
        _limits: { maxBytes?: number; maxMessages?: number },
      ) => msgs.slice(0, 1),
    );
    const result = await assembleContext(
      {
        agentRunId: RUN_ID,
        messages: [{ id: "m1" }, { id: "m2" }],
        maxMessages: 1,
      },
      { compactMessages },
    );
    expect(result.isOk()).toBe(true);
    expect(compactMessages).toHaveBeenCalledOnce();
    const call = compactMessages.mock.calls[0];
    expect(call).toBeDefined();
    expect(call?.[1]).toEqual({ maxMessages: 1 });
    if (result.isOk()) {
      expect(result.value.messages).toHaveLength(1);
    }
  });

  it("applies truncateToolArgs after compactMessages", async () => {
    const order: string[] = [];
    const compactMessages = vi.fn(
      (
        msgs: ReadonlyArray<unknown>,
        _limits: { maxBytes?: number; maxMessages?: number },
      ) => {
        order.push("compact");
        return msgs;
      },
    );
    const truncateToolArgs = vi.fn((msgs: ReadonlyArray<unknown>) => {
      order.push("truncate");
      return msgs;
    });
    const result = await assembleContext(
      {
        agentRunId: RUN_ID,
        messages: [{ id: "m1" }],
      },
      { compactMessages, truncateToolArgs },
    );
    expect(result.isOk()).toBe(true);
    expect(order).toEqual(["compact", "truncate"]);
  });

  it("historyOffloaded is false in Phase 04 passthrough", async () => {
    const result = await assembleContext({
      agentRunId: RUN_ID,
      messages: [],
    });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.historyOffloaded).toBe(false);
    }
  });
});

describe("assembleContext — async hooks", () => {
  it("injects summary as system message when summarizeHistory returns offloadedMessageCount > 0", async () => {
    const summarizeHistory = vi.fn().mockResolvedValue({
      summary: "Test summary",
      offloadedPath: "/conversation_history/t/1.md",
      offloadedMessageCount: 5,
      offloadedByteCount: 1000,
    });
    const result = await assembleContext(
      { agentRunId: RUN_ID, messages: [{ id: "m1" }] },
      { summarizeHistory },
    );
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.historyOffloaded).toBe(true);
      expect(result.value.droppedMessageCount).toBe(5);
      expect(result.value.droppedByteCount).toBe(1000);
      // First message should be the injected system summary
      const first = result.value.messages[0] as { role: string; content: string };
      expect(first.role).toBe("system");
      expect(first.content).toBe("Test summary");
    }
  });

  it("historyOffloaded stays false when summarizeHistory returns 0 offloaded", async () => {
    const summarizeHistory = vi.fn().mockResolvedValue({
      summary: "",
      offloadedPath: "",
      offloadedMessageCount: 0,
      offloadedByteCount: 0,
    });
    const result = await assembleContext(
      { agentRunId: RUN_ID, messages: [{ id: "m1" }] },
      { summarizeHistory },
    );
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.historyOffloaded).toBe(false);
    }
  });

  it("offloadHistory sets historyOffloaded true when offloadedMessageCount > 0", async () => {
    const offloadHistory = vi.fn().mockResolvedValue({
      offloadedPath: "/conversation_history/t/1.md",
      offloadedMessageCount: 3,
      offloadedByteCount: 500,
    });
    const result = await assembleContext(
      { agentRunId: RUN_ID, messages: [{ id: "m1" }] },
      { offloadHistory },
    );
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.historyOffloaded).toBe(true);
      expect(result.value.droppedMessageCount).toBe(3);
    }
  });
});
