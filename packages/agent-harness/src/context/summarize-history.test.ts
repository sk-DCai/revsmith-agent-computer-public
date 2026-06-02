import { type Result, err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import type { HarnessError } from "../runtime/errors.js";
import type { AgentRunId, AgentThreadId } from "../runtime/run-config.js";
import type { VfsBackend, WriteInput } from "../vfs/protocol.js";
import { RECENT_MESSAGES_TO_KEEP } from "./threshold-policy.js";
import type { HarnessMessage } from "./preserve-tool-pairs.js";
import {
  summarizeHistory,
  type SummarizeHistoryDeps,
} from "./summarize-history.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const THREAD_ID = "thread-test-summ" as AgentThreadId;
const RUN_ID = "run-test-summ" as AgentRunId;

type WriteResult = Result<void, HarnessError>;
type WriteImpl = (_input: WriteInput) => Promise<WriteResult>;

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

function makeDeps(
  vfs: VfsBackend,
  generateText: SummarizeHistoryDeps["generateText"] = vi
    .fn()
    .mockResolvedValue({ text: "Summary text here" }),
): SummarizeHistoryDeps {
  return {
    generateText,
    model: { provider: "test", modelId: "test-model" },
    offloadDeps: {
      vfs,
      agentThreadId: THREAD_ID,
      agentRunId: RUN_ID,
      eventSeq: 1,
    },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("summarizeHistory", () => {
  describe("empty messages", () => {
    it("returns ok with empty summary and zero counts when messages is empty", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn();
      const deps = makeDeps(vfs, mockGenerateText);

      const result = await summarizeHistory([], deps);

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.summary).toBe("");
      expect(value.offloadedPath).toBe("");
      expect(value.offloadedMessageCount).toBe(0);
      expect(value.offloadedByteCount).toBe(0);
      expect(mockGenerateText).not.toHaveBeenCalled();
    });
  });

  describe("messages below threshold (all in recent, none offloaded)", () => {
    it("returns ok with empty summary when all messages fit in the recent window", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn();
      const deps = makeDeps(vfs, mockGenerateText);
      // Fewer than RECENT_MESSAGES_TO_KEEP — nothing to offload
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP - 1);

      const result = await summarizeHistory(messages, deps);

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.summary).toBe("");
      expect(value.offloadedMessageCount).toBe(0);
      expect(mockGenerateText).not.toHaveBeenCalled();
    });

    it("returns ok with empty summary when messages exactly equals RECENT_MESSAGES_TO_KEEP", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn();
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP);

      const result = await summarizeHistory(messages, deps);

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.summary).toBe("");
      expect(value.offloadedMessageCount).toBe(0);
      expect(mockGenerateText).not.toHaveBeenCalled();
    });
  });

  describe("messages above threshold", () => {
    it("calls offloadHistory and generateText when messages exceed the window", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn().mockResolvedValue({ text: "My summary" });
      const deps = makeDeps(vfs, mockGenerateText);
      // More than RECENT_MESSAGES_TO_KEEP to trigger offloading
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isOk()).toBe(true);
      expect(vfs.write).toHaveBeenCalledOnce();
      expect(mockGenerateText).toHaveBeenCalledOnce();
    });

    it("calls generateText with a user message containing the serialized older messages", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn().mockResolvedValue({ text: "My summary" });
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 3);

      await summarizeHistory(messages, deps);

      const callArgs = mockGenerateText.mock.calls[0]?.[0] as {
        messages: Array<{ role: string; content: string }>;
        maxTokens?: number;
      };
      expect(callArgs).toBeDefined();
      expect(callArgs.messages).toHaveLength(1);
      expect(callArgs.messages[0]?.role).toBe("user");
      // The prompt should contain the serialized older messages
      expect(callArgs.messages[0]?.content).toContain("msg-0");
      expect(callArgs.maxTokens).toBe(600);
    });

    it("passes the opaque model through to generateText", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn().mockResolvedValue({ text: "My summary" });
      const opaqueModel = { _opaque: true, modelId: "custom-model" };
      const deps: SummarizeHistoryDeps = {
        generateText: mockGenerateText,
        model: opaqueModel,
        offloadDeps: {
          vfs,
          agentThreadId: THREAD_ID,
          agentRunId: RUN_ID,
          eventSeq: 99,
        },
      };
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 2);

      await summarizeHistory(messages, deps);

      const callArgs = mockGenerateText.mock.calls[0]?.[0] as {
        model: unknown;
      };
      expect(callArgs.model).toBe(opaqueModel);
    });

    it("prefixes the summary with the canonical header", async () => {
      const vfs = makeMockVfs();
      const summaryText = "The user wants to build feature X.";
      const mockGenerateText = vi
        .fn()
        .mockResolvedValue({ text: summaryText });
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.summary).toBe(
        "[Conversation summary — history offloaded to VFS]\n\n" + summaryText,
      );
    });

    it("returns the offload metadata from offloadHistory", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi
        .fn()
        .mockResolvedValue({ text: "Summary text here" });
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isOk()).toBe(true);
      const value = result._unsafeUnwrap();
      expect(value.offloadedMessageCount).toBe(5);
      expect(value.offloadedPath).toContain(THREAD_ID);
      expect(value.offloadedByteCount).toBeGreaterThan(0);
    });
  });

  describe("generateText throwing", () => {
    it("returns err with kind vendor_error when generateText throws an Error", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi
        .fn()
        .mockRejectedValue(new Error("Network timeout"));
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isErr()).toBe(true);
      const error = result._unsafeUnwrapErr();
      expect(error.kind).toBe("vendor_error");
      if (error.kind === "vendor_error") {
        expect(error.message).toBe("Network timeout");
      }
    });

    it("returns err with kind vendor_error and fallback message when generateText throws a non-Error", async () => {
      const vfs = makeMockVfs();
      const mockGenerateText = vi.fn().mockRejectedValue("string error");
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isErr()).toBe(true);
      const error = result._unsafeUnwrapErr();
      expect(error.kind).toBe("vendor_error");
      if (error.kind === "vendor_error") {
        expect(error.message).toBe("generateText failed");
      }
    });
  });

  describe("offloadHistory VFS failure", () => {
    it("propagates the error from offloadHistory when vfs.write fails", async () => {
      const writeError: HarnessError = {
        kind: "tool_error",
        toolName: "conversation_history_backend",
        code: "write_failed",
        message: "disk full",
      };
      const vfs = makeMockVfs((_input: WriteInput) =>
        Promise.resolve(err(writeError)),
      );
      const mockGenerateText = vi.fn();
      const deps = makeDeps(vfs, mockGenerateText);
      const messages = makeMessages(RECENT_MESSAGES_TO_KEEP + 5);

      const result = await summarizeHistory(messages, deps);

      expect(result.isErr()).toBe(true);
      expect(result._unsafeUnwrapErr()).toEqual(writeError);
      // generateText should NOT have been called since offload failed
      expect(mockGenerateText).not.toHaveBeenCalled();
    });
  });
});
