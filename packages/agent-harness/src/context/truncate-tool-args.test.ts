import { describe, expect, it } from "vitest";
import { truncateToolArgs } from "./truncate-tool-args.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";

// Helper to build messages with minimal boilerplate.
function makeMsg(
  overrides: Partial<HarnessMessage> & Pick<HarnessMessage, "role">,
  id = overrides.id ?? Math.random().toString(36).slice(2),
): HarnessMessage {
  return {
    id,
    content: null,
    ...overrides,
  };
}

function bigContent(bytes: number): string {
  return "x".repeat(bytes);
}

describe("truncateToolArgs", () => {
  it("returns empty array for empty input", () => {
    expect(truncateToolArgs([])).toEqual([]);
  });

  it("does not mutate the input array", () => {
    const msg: HarnessMessage = makeMsg({ role: "tool", id: "t1", content: bigContent(10_000), toolCallId: "call1" });
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: "hi",
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });
    const input: HarnessMessage[] = [assistant, msg];
    const originalContent = msg.content;
    truncateToolArgs(input, { recentMessagesToKeep: 0, maxInlineBytes: 100 });
    // Original message object must be unchanged.
    expect(msg.content).toBe(originalContent);
    // Input array must be unchanged.
    expect(input[1]).toBe(msg);
  });

  it("recentMessagesToKeep=0 makes ALL messages eligible for truncation", () => {
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: bigContent(500),
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });
    const tool: HarnessMessage = makeMsg({
      role: "tool",
      id: "t1",
      content: bigContent(500),
      toolCallId: "call1",
    });

    const result = truncateToolArgs([assistant, tool], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    expect(typeof result[0]?.content).toBe("string");
    expect(result[0]?.content as string).toContain("[truncated: see result ref for full body]");
    expect(typeof result[1]?.content).toBe("string");
    expect(result[1]?.content as string).toContain("[truncated: see result ref for full body]");
  });

  it("does NOT truncate content that fits within maxInlineBytes", () => {
    const small = "small content";
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: small,
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });
    const tool: HarnessMessage = makeMsg({
      role: "tool",
      id: "t1",
      content: small,
      toolCallId: "call1",
    });

    const result = truncateToolArgs([assistant, tool], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 4096,
    });

    // Content must be unchanged (JSON.stringify("small content") is 15 chars, well under 4096).
    expect(result[0]?.content).toBe(small);
    expect(result[1]?.content).toBe(small);
  });

  it("truncates large content in an older tool message", () => {
    const largeContent = bigContent(10_000);
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: "ask",
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });
    const tool: HarnessMessage = makeMsg({
      role: "tool",
      id: "t1",
      content: largeContent,
      toolCallId: "call1",
    });
    // recentMessagesToKeep=1 means assistant is "older", tool is recent.
    // recentMessagesToKeep=0 means both are "older".
    const result = truncateToolArgs([assistant, tool], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    const toolResult = result[1];
    expect(typeof toolResult?.content).toBe("string");
    const content = toolResult?.content as string;
    expect(content).toContain("[truncated: see result ref for full body]");
    // Preview should not exceed maxInlineBytes / 2 chars from serialized form.
    expect(content.length).toBeLessThan(largeContent.length);
  });

  it("does NOT truncate content in recent messages", () => {
    const largeContent = bigContent(10_000);
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: "old",
    });
    const recentTool: HarnessMessage = makeMsg({
      role: "tool",
      id: "t1",
      content: largeContent,
      toolCallId: "call1",
    });
    const recentAssistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a2",
      content: largeContent,
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });

    // With recentMessagesToKeep=2, the last two messages are protected.
    const result = truncateToolArgs([assistant, recentAssistant, recentTool], {
      recentMessagesToKeep: 2,
      maxInlineBytes: 100,
    });

    // The recent assistant and tool messages must be unchanged.
    expect(result[1]?.content).toBe(largeContent);
    expect(result[2]?.content).toBe(largeContent);
  });

  it("tool-pair invariant holds: call + result both survive after truncation", () => {
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: bigContent(500),
      toolCalls: [{ toolCallId: "call1", toolName: "myTool" }],
    });
    const tool: HarnessMessage = makeMsg({
      role: "tool",
      id: "t1",
      content: bigContent(500),
      toolCallId: "call1",
    });

    const result = truncateToolArgs([assistant, tool], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    // Both messages must still be present (pair intact).
    expect(result).toHaveLength(2);
    expect(result[0]?.role).toBe("assistant");
    expect(result[1]?.role).toBe("tool");
  });

  it("system messages are returned unchanged", () => {
    const sys: HarnessMessage = makeMsg({
      role: "system",
      id: "s1",
      content: bigContent(10_000),
    });

    const result = truncateToolArgs([sys], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    expect(result[0]?.content).toBe(sys.content);
  });

  it("user messages are returned unchanged", () => {
    const user: HarnessMessage = makeMsg({
      role: "user",
      id: "u1",
      content: bigContent(10_000),
    });

    const result = truncateToolArgs([user], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    expect(result[0]?.content).toBe(user.content);
  });

  it("uses defaults when no options provided", () => {
    // Build RECENT_MESSAGES_TO_KEEP + 1 messages so that index 0 is "older".
    const messages: HarnessMessage[] = [];
    for (let i = 0; i < 12; i++) {
      messages.push(
        makeMsg({ role: "user", id: `u${i}`, content: `msg ${i}` }),
      );
    }

    // Default recentMessagesToKeep is 10, so messages[0] and messages[1] are older.
    // Default maxInlineBytes is 4096. "msg 0" serializes to 7 chars — no truncation expected.
    const result = truncateToolArgs(messages);
    expect(result).toHaveLength(12);
    // Small user messages should not be truncated.
    expect(result[0]?.content).toBe("msg 0");
  });

  it("result array has same length as input when all pairs are intact", () => {
    const messages: HarnessMessage[] = [
      makeMsg({ role: "user", id: "u1", content: "hello" }),
      makeMsg({
        role: "assistant",
        id: "a1",
        content: bigContent(200),
        toolCalls: [{ toolCallId: "c1", toolName: "t" }],
      }),
      makeMsg({ role: "tool", id: "t1", content: bigContent(200), toolCallId: "c1" }),
      makeMsg({ role: "user", id: "u2", content: "done" }),
    ];

    const result = truncateToolArgs(messages, {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    expect(result).toHaveLength(4);
  });

  it("truncated assistant message content ends with truncation marker", () => {
    const assistant: HarnessMessage = makeMsg({
      role: "assistant",
      id: "a1",
      content: bigContent(2000),
    });

    const result = truncateToolArgs([assistant], {
      recentMessagesToKeep: 0,
      maxInlineBytes: 100,
    });

    const content = result[0]?.content as string;
    expect(content).toMatch(/\.\.\. \[truncated: see result ref for full body\]$/);
  });
});
