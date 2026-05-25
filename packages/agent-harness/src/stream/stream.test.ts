import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { createInMemorySeqAllocator } from "../events/event-seq.js";
import type { AgentRunEvent } from "../events/event-envelope.js";
import { createInMemoryEventLedger } from "../events/local-event-ledger.js";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import { adaptAiSdkUiChunk } from "./ai-sdk-stream.js";
import {
  StreamResumeCursorSchema,
  resumeStream,
  type RunHandle,
} from "./stream-resume.js";
import type { TimelineEvent } from "./timeline-event.js";
import { TimelineEventSchema } from "./timeline-event.js";
import { pipeDurableAgentStreamToLedger } from "./writable-bridge.js";

const RUN = AgentRunIdSchema.parse("run_stream");

describe("TimelineEventSchema", () => {
  it("accepts every variant", () => {
    const fixtures: TimelineEvent[] = [
      { kind: "text.delta", messageId: "m1", text: "hi" },
      { kind: "text.completed", messageId: "m1" },
      { kind: "reasoning.delta", messageId: "m1", text: "thinking" },
      { kind: "tool-call.delta", toolCallId: "c1", toolName: "t", argsDelta: {} },
      {
        kind: "tool-call.started",
        toolCallId: "c1",
        toolName: "t",
        argsRedacted: { x: 1 },
      },
      {
        kind: "tool-output.delta",
        toolCallId: "c1",
        previewKind: "text",
        preview: "hello",
      },
      { kind: "tool-output.completed", toolCallId: "c1", resultRefIds: ["r1"] },
      {
        kind: "tool-output.failed",
        toolCallId: "c1",
        code: "internal",
        message: "boom",
      },
      { kind: "finish", reason: "stop", tokensIn: 10, tokensOut: 20 },
      {
        kind: "error",
        error: { kind: "programmer_error", message: "boom" },
      },
    ];
    for (const fixture of fixtures) {
      expect(TimelineEventSchema.safeParse(fixture).success).toBe(true);
    }
  });

  it("rejects an unknown kind", () => {
    expect(
      TimelineEventSchema.safeParse({ kind: "telepathic.update" }).success,
    ).toBe(false);
  });
});

describe("adaptAiSdkUiChunk", () => {
  it("text-start emits no events", () => {
    const r = adaptAiSdkUiChunk({ type: "text-start", id: "m1" });
    expect(r.isOk() && r.value).toEqual([]);
  });

  it("text-delta emits text.delta", () => {
    const r = adaptAiSdkUiChunk({
      type: "text-delta",
      id: "m1",
      delta: "hello",
    });
    expect(r.isOk() && r.value).toEqual([
      { kind: "text.delta", messageId: "m1", text: "hello" },
    ]);
  });

  it("text-end emits text.completed", () => {
    const r = adaptAiSdkUiChunk({ type: "text-end", id: "m1" });
    expect(r.isOk() && r.value).toEqual([
      { kind: "text.completed", messageId: "m1" },
    ]);
  });

  it("reasoning-start/-end emit no events", () => {
    expect(
      adaptAiSdkUiChunk({ type: "reasoning-start", id: "m1" }).isOk(),
    ).toBe(true);
    const r = adaptAiSdkUiChunk({ type: "reasoning-start", id: "m1" });
    expect(r.isOk() && r.value).toEqual([]);
    const e = adaptAiSdkUiChunk({ type: "reasoning-end", id: "m1" });
    expect(e.isOk() && e.value).toEqual([]);
  });

  it("reasoning-delta emits reasoning.delta", () => {
    const r = adaptAiSdkUiChunk({
      type: "reasoning-delta",
      id: "m1",
      delta: "think",
    });
    expect(r.isOk() && r.value).toEqual([
      { kind: "reasoning.delta", messageId: "m1", text: "think" },
    ]);
  });

  it("tool-input-start emits tool-call.delta with undefined argsDelta", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-input-start",
      toolCallId: "c1",
      toolName: "search",
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-call.delta",
        toolCallId: "c1",
        toolName: "search",
        argsDelta: undefined,
      },
    ]);
  });

  it("tool-input-delta emits tool-call.delta with text delta", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-input-delta",
      toolCallId: "c1",
      inputTextDelta: "{",
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-call.delta",
        toolCallId: "c1",
        toolName: "",
        argsDelta: "{",
      },
    ]);
  });

  it("tool-input-available emits tool-call.started", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-input-available",
      toolCallId: "c1",
      toolName: "search",
      input: { q: "x" },
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-call.started",
        toolCallId: "c1",
        toolName: "search",
        argsRedacted: { q: "x" },
      },
    ]);
  });

  it("tool-input-error emits tool-output.failed", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-input-error",
      toolCallId: "c1",
      toolName: "search",
      input: {},
      errorText: "bad input",
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-output.failed",
        toolCallId: "c1",
        code: "tool_input_error",
        message: "bad input",
      },
    ]);
  });

  it("tool-output-available (terminal) emits delta + completed", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-output-available",
      toolCallId: "c1",
      output: { ok: true },
    });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    expect(r.value).toHaveLength(2);
    expect(r.value[0]?.kind).toBe("tool-output.delta");
    expect(r.value[1]?.kind).toBe("tool-output.completed");
  });

  it("tool-output-available (preliminary) emits only delta", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-output-available",
      toolCallId: "c1",
      output: "streaming",
      preliminary: true,
    });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    expect(r.value).toHaveLength(1);
    expect(r.value[0]?.kind).toBe("tool-output.delta");
  });

  it("tool-output-error emits tool-output.failed", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-output-error",
      toolCallId: "c1",
      errorText: "kaboom",
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-output.failed",
        toolCallId: "c1",
        code: "tool_output_error",
        message: "kaboom",
      },
    ]);
  });

  it("tool-output-denied emits tool-output.failed", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-output-denied",
      toolCallId: "c1",
    });
    expect(r.isOk() && r.value).toEqual([
      {
        kind: "tool-output.failed",
        toolCallId: "c1",
        code: "tool_output_denied",
        message: "tool output denied",
      },
    ]);
  });

  it("tool-approval-request emits no events", () => {
    const r = adaptAiSdkUiChunk({
      type: "tool-approval-request",
      approvalId: "a1",
      toolCallId: "c1",
    });
    expect(r.isOk() && r.value).toEqual([]);
  });

  it("source-url, source-document, file emit no events", () => {
    expect(
      adaptAiSdkUiChunk({
        type: "source-url",
        sourceId: "s1",
        url: "https://x",
      }).isOk(),
    ).toBe(true);
    expect(
      adaptAiSdkUiChunk({
        type: "source-document",
        sourceId: "s1",
        mediaType: "application/pdf",
        title: "x",
      }).isOk(),
    ).toBe(true);
    expect(
      adaptAiSdkUiChunk({
        type: "file",
        url: "https://x",
        mediaType: "image/png",
      }).isOk(),
    ).toBe(true);
  });

  it("start, start-step, finish-step emit no events", () => {
    expect(adaptAiSdkUiChunk({ type: "start" }).isOk()).toBe(true);
    const s = adaptAiSdkUiChunk({ type: "start-step" });
    expect(s.isOk() && s.value).toEqual([]);
    const f = adaptAiSdkUiChunk({ type: "finish-step" });
    expect(f.isOk() && f.value).toEqual([]);
  });

  it("finish emits finish TimelineEvent", () => {
    const r = adaptAiSdkUiChunk({ type: "finish", finishReason: "stop" });
    expect(r.isOk() && r.value).toEqual([
      { kind: "finish", reason: "stop" },
    ]);
  });

  it("abort emits cancelled error", () => {
    const r = adaptAiSdkUiChunk({ type: "abort", reason: "user" });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    expect(r.value).toHaveLength(1);
    const first = r.value[0];
    expect(first?.kind).toBe("error");
    if (first?.kind === "error") {
      expect(first.error.kind).toBe("cancelled");
    }
  });

  it("error emits vendor_error", () => {
    const r = adaptAiSdkUiChunk({ type: "error", errorText: "vendor said no" });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    const first = r.value[0];
    expect(first?.kind).toBe("error");
    if (first?.kind === "error" && first.error.kind === "vendor_error") {
      expect(first.error.vendor).toBe("ai_sdk");
      expect(first.error.message).toBe("vendor said no");
    }
  });

  it("message-metadata emits no events", () => {
    const r = adaptAiSdkUiChunk({
      type: "message-metadata",
      messageMetadata: { foo: "bar" },
    });
    expect(r.isOk() && r.value).toEqual([]);
  });

  it("data-* chunks emit no events (Phase 04 ignores data parts)", () => {
    // The `data-*` family is templated on the user's UIDataTypes. We assert
    // that any `data-...` discriminator is accepted as a no-op so vendor
    // changes don't fail-fast here.
    const r = adaptAiSdkUiChunk({
      type: "data-custom",
      data: { x: 1 },
    } as unknown as UIMessageChunk);
    expect(r.isOk() && r.value).toEqual([]);
  });

  it("unknown chunk type returns err(vendor_error)", () => {
    const r = adaptAiSdkUiChunk({
      type: "telepathic-update",
    } as unknown as UIMessageChunk);
    expect(r.isErr()).toBe(true);
    if (r.isErr() && r.error.kind === "vendor_error") {
      expect(r.error.vendor).toBe("ai_sdk");
      expect(r.error.message).toContain("unknown UIMessageChunk kind");
    }
  });
});

describe("pipeDurableAgentStreamToLedger", () => {
  it("forwards chunks to downstream in order and appends ledger events", async () => {
    const seen: UIMessageChunk[] = [];
    const downstream = new WritableStream<UIMessageChunk>({
      write(chunk: UIMessageChunk): void {
        seen.push(chunk);
      },
    });
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();

    const { writable, done } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger,
      allocator,
      downstream,
    });

    const writer = writable.getWriter();
    await writer.write({ type: "text-delta", id: "m1", delta: "hi" });
    await writer.write({ type: "text-delta", id: "m1", delta: " there" });
    await writer.close();

    const finalResult = await done;
    expect(finalResult.isOk()).toBe(true);

    expect(seen).toHaveLength(2);
    expect(seen[0]?.type).toBe("text-delta");

    const events: AgentRunEvent[] = [];
    for await (const ev of ledger.read({ agentRunId: RUN })) {
      events.push(ev);
    }
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events.every((e) => e.type === "model.chunk")).toBe(true);
  });

  it("invokes onTimelineEvent callback after downstream write", async () => {
    const writeOrder: string[] = [];
    const downstream = new WritableStream<UIMessageChunk>({
      write(): void {
        writeOrder.push("downstream");
      },
    });
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();
    const seenTimeline: TimelineEvent[] = [];

    const { writable, done } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger,
      allocator,
      downstream,
      onTimelineEvent: (ev) => {
        writeOrder.push("timeline");
        seenTimeline.push(ev);
      },
    });

    const writer = writable.getWriter();
    await writer.write({ type: "text-delta", id: "m1", delta: "x" });
    await writer.close();
    await done;

    // downstream must be written before timeline callback fires.
    expect(writeOrder[0]).toBe("downstream");
    expect(writeOrder[1]).toBe("timeline");
    expect(seenTimeline).toEqual([
      { kind: "text.delta", messageId: "m1", text: "x" },
    ]);
  });

  it("forwarding completes even when ledger.append rejects", async () => {
    const seen: UIMessageChunk[] = [];
    const downstream = new WritableStream<UIMessageChunk>({
      write(chunk: UIMessageChunk): void {
        seen.push(chunk);
      },
    });
    // Stub a ledger whose append always fails.
    const failingLedger = {
      append: async () => {
        const { err } = await import("neverthrow");
        return err({ kind: "programmer_error" as const, message: "ledger boom" });
      },
      read: () => ({
        async *[Symbol.asyncIterator]() {
          // empty
        },
      }),
      head: async () => ({ seq: 0 }),
    };
    const allocator = createInMemorySeqAllocator();

    const { writable, done } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger: failingLedger,
      allocator,
      downstream,
    });

    const writer = writable.getWriter();
    await writer.write({ type: "text-delta", id: "m1", delta: "x" });
    await writer.close();

    // Downstream must have observed the chunk regardless of ledger failure.
    expect(seen).toHaveLength(1);
    const finalResult = await done;
    expect(finalResult.isErr()).toBe(true);
    if (finalResult.isErr()) {
      expect(finalResult.error.kind).toBe("programmer_error");
    }
  });

  it("aborting the upstream writer propagates to downstream", async () => {
    let downstreamAborted = false;
    const downstream = new WritableStream<UIMessageChunk>({
      write(): void {
        // no-op
      },
      abort(): void {
        downstreamAborted = true;
      },
    });
    const ledger = createInMemoryEventLedger();
    const allocator = createInMemorySeqAllocator();

    const { writable } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger,
      allocator,
      downstream,
    });

    const writer = writable.getWriter();
    await writer.abort(new Error("upstream gone"));
    expect(downstreamAborted).toBe(true);
  });
});

describe("StreamResumeCursorSchema", () => {
  it("accepts a valid cursor", () => {
    expect(
      StreamResumeCursorSchema.safeParse({
        agentRunId: RUN,
        startIndex: 0,
      }).success,
    ).toBe(true);
  });

  it("rejects a negative startIndex", () => {
    expect(
      StreamResumeCursorSchema.safeParse({
        agentRunId: RUN,
        startIndex: -1,
      }).success,
    ).toBe(false);
  });

  it("rejects a non-integer startIndex", () => {
    expect(
      StreamResumeCursorSchema.safeParse({
        agentRunId: RUN,
        startIndex: 1.5,
      }).success,
    ).toBe(false);
  });

  it("rejects an empty agentRunId", () => {
    expect(
      StreamResumeCursorSchema.safeParse({
        agentRunId: "",
        startIndex: 0,
      }).success,
    ).toBe(false);
  });
});

describe("resumeStream", () => {
  it("returns the run's readable on happy path", () => {
    const sentinel = new ReadableStream<UIMessageChunk>({
      start(controller): void {
        controller.close();
      },
    });
    let observedIndex: number | undefined;
    const run: RunHandle = {
      getReadable(opts) {
        observedIndex = opts.startIndex;
        return sentinel;
      },
    };
    const r = resumeStream({
      run,
      cursor: { agentRunId: RUN, startIndex: 5 },
    });
    expect(r.isOk()).toBe(true);
    expect(observedIndex).toBe(5);
    if (r.isOk()) {
      expect(r.value).toBe(sentinel);
    }
  });

  it("wraps a thrown error as vendor_error", () => {
    const run: RunHandle = {
      getReadable(): ReadableStream<UIMessageChunk> {
        throw new Error("workflow rejected resume");
      },
    };
    const r = resumeStream({
      run,
      cursor: { agentRunId: RUN, startIndex: 0 },
    });
    expect(r.isErr()).toBe(true);
    if (r.isErr() && r.error.kind === "vendor_error") {
      expect(r.error.vendor).toBe("workflow");
      expect(r.error.message).toContain("workflow rejected resume");
    }
  });

  it("rejects an invalid cursor with validation_error", () => {
    const run: RunHandle = {
      getReadable(): ReadableStream<UIMessageChunk> {
        return new ReadableStream();
      },
    };
    const r = resumeStream({
      run,
      // Cast through unknown so we can exercise the validation branch.
      cursor: { agentRunId: RUN, startIndex: -1 } as unknown as {
        agentRunId: typeof RUN;
        startIndex: number;
      },
    });
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("validation_error");
    }
  });
});
