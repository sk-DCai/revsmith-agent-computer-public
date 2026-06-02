import { type Result, ok, err } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import type { VfsBackend, WriteInput } from "../vfs/protocol.js";
import type { HarnessError } from "../runtime/errors.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";
import { RECENT_MESSAGES_TO_KEEP } from "./threshold-policy.js";
import { offloadHistory } from "./offload-history.js";
import type { AgentRunId, AgentThreadId } from "../runtime/run-config.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMsg(
  id: string,
  role: HarnessMessage["role"],
  overrides: Partial<HarnessMessage> = {},
): HarnessMessage {
  return { id, role, content: `content-${id}`, ...overrides };
}

function makeMessages(count: number): ReadonlyArray<HarnessMessage> {
  return Array.from({ length: count }, (_, i) =>
    makeMsg(`msg-${i}`, i % 2 === 0 ? "user" : "assistant"),
  );
}

const THREAD_ID = "thread-abc" as AgentThreadId;
const RUN_ID = "run-xyz" as AgentRunId;

function makeDeps(vfs: VfsBackend) {
  return {
    vfs,
    agentThreadId: THREAD_ID,
    agentRunId: RUN_ID,
    eventSeq: 42,
  };
}

type WriteResult = Result<void, HarnessError>;
type WriteImpl = (_input: WriteInput) => Promise<WriteResult>;

function makeMockVfs(writeImpl?: WriteImpl): VfsBackend {
  const defaultImpl: WriteImpl = (_input) => Promise.resolve(ok(undefined));
  return {
    write: vi.fn().mockImplementation(writeImpl ?? defaultImpl),
    read: vi.fn(),
    ls: vi.fn(),
    stat: vi.fn(),
    edit: vi.fn(),
    glob: vi.fn(),
    grep: vi.fn(),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("offloadHistory", () => {
  describe("empty message list", () => {
    it("returns ok with 0 offloadedMessageCount and empty offloadedPath", async () => {
      const vfs = makeMockVfs();
      const result = await offloadHistory([], makeDeps(vfs));

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedMessageCount).toBe(0);
      expect(value.offloadedPath).toBe("");
      expect(value.offloadedByteCount).toBe(0);
      expect(value.remainingMessages).toEqual([]);
      expect(vfs.write).not.toHaveBeenCalled();
    });
  });

  describe(`fewer than ${RECENT_MESSAGES_TO_KEEP} messages`, () => {
    it("returns ok with 0 offloaded when count <= RECENT_MESSAGES_TO_KEEP", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(5); // 5 < 10
      const result = await offloadHistory(messages, makeDeps(vfs));

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedMessageCount).toBe(0);
      expect(value.offloadedPath).toBe("");
      expect(value.remainingMessages).toHaveLength(5);
      expect(vfs.write).not.toHaveBeenCalled();
    });

    it("returns ok with 0 offloaded when count === RECENT_MESSAGES_TO_KEEP", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP);
      const result = await offloadHistory(messages, makeDeps(vfs));

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedMessageCount).toBe(0);
      expect(value.offloadedPath).toBe("");
      expect(vfs.write).not.toHaveBeenCalled();
    });
  });

  describe("more than RECENT_MESSAGES_TO_KEEP messages", () => {
    it("offloads older messages and keeps recent ones", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(15); // 15 total → 5 older, 10 recent
      const result = await offloadHistory(messages, makeDeps(vfs));

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedMessageCount).toBe(5);
      expect(value.remainingMessages).toHaveLength(RECENT_MESSAGES_TO_KEEP);
      expect(value.offloadedByteCount).toBeGreaterThan(0);
      expect(vfs.write).toHaveBeenCalledOnce();
    });

    it("offloaded path contains agentThreadId and eventSeq", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(15);
      const result = await offloadHistory(messages, makeDeps(vfs));

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedPath).toContain(THREAD_ID);
      expect(value.offloadedPath).toContain("42");
      expect(value.offloadedPath).toMatch(
        /^\/conversation_history\/thread-abc\/42\.md$/,
      );
    });

    it("calls vfs.write with the correct path and mediaType", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(15);
      await offloadHistory(messages, makeDeps(vfs));

      const calls = (vfs.write as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls).toHaveLength(1);
      const writeCall = calls[0]?.[0] as { path: string; mediaType: string; bytes: unknown };
      expect(writeCall).toBeDefined();
      expect(writeCall.path).toBe(`/conversation_history/${THREAD_ID}/42.md`);
      expect(writeCall.mediaType).toBe("text/markdown");
      expect(writeCall.bytes).toBeInstanceOf(Uint8Array);
    });

    it("remaining messages are the last RECENT_MESSAGES_TO_KEEP messages", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(15);
      const result = await offloadHistory(messages, makeDeps(vfs));

      const value = result._unsafeUnwrap();
      // The remaining messages should be the last 10
      const expectedRemaining = messages.slice(5);
      expect(value.remainingMessages.map((m) => m.id)).toEqual(
        expectedRemaining.map((m) => m.id),
      );
    });

    it("offloadedMessages contains exactly the messages written to VFS", async () => {
      const vfs = makeMockVfs();
      const messages = makeMessages(15); // 5 older, 10 recent
      const result = await offloadHistory(messages, makeDeps(vfs));

      const value = result._unsafeUnwrap();
      expect(value.offloadedMessages).toHaveLength(value.offloadedMessageCount);
      // offloadedMessages + remainingMessages should account for all input messages
      const allIds = new Set([
        ...value.offloadedMessages.map((m) => m.id),
        ...value.remainingMessages.map((m) => m.id),
      ]);
      expect(allIds.size).toBe(messages.length);
    });
  });

  describe("VFS write failure", () => {
    it("returns err with the HarnessError when vfs.write fails", async () => {
      const writeError: HarnessError = {
        kind: "tool_error",
        toolName: "conversation_history_backend",
        code: "write_failed",
        message: "disk full",
      };
      const vfs = makeMockVfs((_input) => Promise.resolve(err(writeError)));
      const messages = makeMessages(15);
      const result = await offloadHistory(messages, makeDeps(vfs));

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(writeError);
    });
  });

  describe("tool-pair integrity", () => {
    it("does not split an assistant+tool pair across older/recent boundary", async () => {
      const vfs = makeMockVfs();

      // Build 11 messages total (RECENT_MESSAGES_TO_KEEP=10 means 1 older).
      // Make the 1st message an assistant that calls a tool, and the 2nd a
      // tool result. With a naive split, msg[0] (assistant) goes to older and
      // msg[1] (tool) goes to recent — breaking the pair.
      const assistantMsg: HarnessMessage = {
        id: "msg-0",
        role: "assistant",
        content: "calling tool",
        toolCalls: [{ toolCallId: "call-1", toolName: "my_tool" }],
      };
      const toolMsg: HarnessMessage = {
        id: "msg-1",
        role: "tool",
        content: "tool result",
        toolCallId: "call-1",
      };
      const rest = Array.from({ length: 9 }, (_, i) =>
        makeMsg(`msg-${i + 2}`, i % 2 === 0 ? "user" : "assistant"),
      );
      const messages: ReadonlyArray<HarnessMessage> = [
        assistantMsg,
        toolMsg,
        ...rest,
      ];
      // 11 messages total → split point = 1 (1 older, 10 recent)
      // assistantMsg would go to older, toolMsg to recent — but toolMsg is
      // an orphan without the assistant. offloadHistory must move toolMsg
      // back so neither side is broken.

      const result = await offloadHistory(messages, makeDeps(vfs));
      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();

      // The tool message should NOT be left orphaned in remainingMessages
      // without its assistant pair.
      const remainingIds = value.remainingMessages.map((m) => m.id);
      const offloadedCount = value.offloadedMessageCount;

      if (offloadedCount === 0) {
        // Everything kept together (both moved to recent) — acceptable
        expect(remainingIds).toContain("msg-0");
        expect(remainingIds).toContain("msg-1");
      } else {
        // If the assistant was offloaded, the tool result must also be
        // offloaded, NOT in remainingMessages.
        if (!remainingIds.includes("msg-0")) {
          expect(remainingIds).not.toContain("msg-1");
        }
      }
    });

    it("offloads a complete assistant+tool pair when both fit in older", async () => {
      const vfs = makeMockVfs();

      // 15 messages: first two form a pair, rest are plain user/assistant
      const assistantMsg: HarnessMessage = {
        id: "msg-0",
        role: "assistant",
        content: "calling tool",
        toolCalls: [{ toolCallId: "call-99", toolName: "my_tool" }],
      };
      const toolMsg: HarnessMessage = {
        id: "msg-1",
        role: "tool",
        content: "tool result",
        toolCallId: "call-99",
      };
      const rest = Array.from({ length: 13 }, (_, i) =>
        makeMsg(`msg-${i + 2}`, i % 2 === 0 ? "user" : "assistant"),
      );
      const messages: ReadonlyArray<HarnessMessage> = [
        assistantMsg,
        toolMsg,
        ...rest,
      ];

      const result = await offloadHistory(messages, makeDeps(vfs));
      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      // Both the pair messages should be offloaded together
      expect(value.offloadedMessageCount).toBe(5);
      expect(value.remainingMessages).toHaveLength(RECENT_MESSAGES_TO_KEEP);
    });
  });
});
