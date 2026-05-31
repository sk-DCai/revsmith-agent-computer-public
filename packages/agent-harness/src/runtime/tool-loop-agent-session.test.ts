// Load-bearing proof of the W3 stream inversion: drive a real `ToolLoopAgent`
// (from `ai`) against a MOCK model, PULL `result.toUIMessageStream()`, drain it
// through `pipeUiMessageStreamToLedger`, and assert the ledger receives the SAME
// event sequence as the DurableAgent (writable-push) path fed the SAME chunks.
//
// This is the only test that proves the push->pull inversion preserves event
// semantics end-to-end through the actual AI SDK runtime.

import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import type { AgentRunEvent } from "../events/event-envelope.js";
import { createInMemorySeqAllocator } from "../events/event-seq.js";
import { createInMemoryEventLedger } from "../events/local-event-ledger.js";
import {
  pipeDurableAgentStreamToLedger,
  pipeUiMessageStreamToLedger,
} from "../stream/writable-bridge.js";
import { AgentRunIdSchema } from "./run-config.js";
import { createToolLoopAgentSession } from "./tool-loop-agent-session.js";

const RUN = AgentRunIdSchema.parse("run_tool_loop");

// Provider-level (`LanguageModelV3StreamPart`) chunks a mock model emits for a
// single text turn. The AI SDK turns these into a richer UIMessageChunk stream
// (start / start-step / text-start / text-delta* / text-end / finish-step /
// finish) when the caller PULLs `toUIMessageStream()`. `@ai-sdk/provider` is a
// transitive (undeclared) dep of the harness, so we type these as the loose
// stream-part shape rather than importing the provider type directly.
function modelStreamParts(): unknown[] {
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "msg-1" },
    { type: "text-delta", id: "msg-1", delta: "Hello" },
    { type: "text-delta", id: "msg-1", delta: ", world" },
    { type: "text-end", id: "msg-1" },
    {
      type: "finish",
      finishReason: "stop",
      // LanguageModelV3Usage uses nested token objects in ai@6.0.188.
      usage: {
        inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, reasoning: 0 },
        totalTokens: 8,
      },
    },
  ];
}

function makeMockModel(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        // The mock model accepts provider-level stream parts; cast through the
        // loose shape the SDK's mock helper expects.
        chunks: modelStreamParts() as never,
        // null = no artificial delay; keep the test fast + deterministic.
        initialDelayInMs: null,
        chunkDelayInMs: null,
      }),
    }),
  });
}

// Collect the UIMessageChunk sequence the ToolLoopAgent's pull-stream produces,
// so the same chunks can be replayed through BOTH the pull bridge and the
// (separate) push bridge for an apples-to-apples ledger comparison.
async function collectUiChunks(
  readable: ReadableStream<UIMessageChunk>,
): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = [];
  const reader = readable.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      out.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return out;
}

function readableFromChunks(
  chunks: readonly UIMessageChunk[],
): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller): void {
      for (const c of chunks) {
        controller.enqueue(c);
      }
      controller.close();
    },
  });
}

async function readLedger(
  ledger: ReturnType<typeof createInMemoryEventLedger>,
): Promise<AgentRunEvent[]> {
  const events: AgentRunEvent[] = [];
  for await (const ev of ledger.read({ agentRunId: RUN })) {
    events.push(ev);
  }
  return events;
}

// Strip non-deterministic envelope fields (eventId, createdAt) so two runs can
// be compared structurally. `seq` is kept — it is the load-bearing ordering.
function normalize(
  events: readonly AgentRunEvent[],
): Array<{ seq: number; type: string; payload: unknown }> {
  return events.map((e) => ({ seq: e.seq, type: e.type, payload: e.payload }));
}

describe("createToolLoopAgentSession", () => {
  it("constructs a session and exposes the underlying ToolLoopAgent", () => {
    const result = createToolLoopAgentSession({
      agentRunId: RUN,
      agentOptions: { model: makeMockModel() },
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    expect(result.value.agentRunId).toBe(RUN);
    expect(typeof result.value.getAgent().stream).toBe("function");
  });

  it("stream() returns a pull-based StreamTextResult (no writable arg)", async () => {
    const result = createToolLoopAgentSession({
      agentRunId: RUN,
      agentOptions: { model: makeMockModel() },
    });
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    // SURPRISE vs the plan: in ai@6.0.188 `ToolLoopAgent.stream(...)` resolves to
    // a `Promise<StreamTextResult>` (not the sync `StreamTextResult` the plan
    // assumed). The PULL contract still holds: await it, then `toUIMessageStream()`.
    // There is NO `writable` parameter. The bare (un-narrowed) ToolLoopAgent also
    // requires an `options` call-option bag alongside the prompt, so we pass `{}`.
    const streamResult = await result.value.stream({ prompt: "hi", options: {} });
    expect(typeof streamResult.toUIMessageStream).toBe("function");
    const chunks = await collectUiChunks(
      streamResult.toUIMessageStream<UIMessage>(),
    );
    const kinds = chunks.map((c) => c.type);
    // The AI SDK emits at minimum text lifecycle + finish for this turn.
    expect(kinds).toContain("text-delta");
    expect(kinds).toContain("finish");
  });
});

describe("W3 stream inversion: pull bridge == push bridge (ledger parity)", () => {
  it("pipeUiMessageStreamToLedger emits the same events as pipeDurableAgentStreamToLedger", async () => {
    // 1) Drive the real ToolLoopAgent (mock model) and PULL its UI stream.
    const sessionResult = createToolLoopAgentSession({
      agentRunId: RUN,
      agentOptions: { model: makeMockModel() },
    });
    expect(sessionResult.isOk()).toBe(true);
    if (sessionResult.isErr()) return;
    const streamResult = await sessionResult.value.stream({
      prompt: "say hello",
      options: {},
    });
    const uiChunks = await collectUiChunks(
      streamResult.toUIMessageStream<UIMessage>(),
    );
    expect(uiChunks.length).toBeGreaterThan(0);

    // 2) PULL path: drain the readable into a ledger.
    const pullLedger = createInMemoryEventLedger();
    const pullBridge = await pipeUiMessageStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger: pullLedger,
      allocator: createInMemorySeqAllocator(),
      readable: readableFromChunks(uiChunks),
    });
    expect(pullBridge.isOk()).toBe(true);

    // 3) PUSH path: feed the SAME chunks through the writable-push bridge.
    const pushLedger = createInMemoryEventLedger();
    const seen: UIMessageChunk[] = [];
    const downstream = new WritableStream<UIMessageChunk>({
      write(chunk): void {
        seen.push(chunk);
      },
    });
    const { writable, done } = pipeDurableAgentStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger: pushLedger,
      allocator: createInMemorySeqAllocator(),
      downstream,
    });
    const writer = writable.getWriter();
    for (const chunk of uiChunks) {
      await writer.write(chunk);
    }
    await writer.close();
    expect((await done).isOk()).toBe(true);
    // The push path also forwards every chunk downstream unchanged.
    expect(seen).toHaveLength(uiChunks.length);

    // 4) The two ledgers must be event-identical (seq + type + payload).
    const pullEvents = normalize(await readLedger(pullLedger));
    const pushEvents = normalize(await readLedger(pushLedger));
    expect(pullEvents).toEqual(pushEvents);

    // And the inversion actually produced ledger content (model.chunk per
    // text-delta + a model.completed at finish), not an empty run.
    expect(pullEvents.length).toBeGreaterThan(0);
    expect(pullEvents.map((e) => e.type)).toContain("model.chunk");
    expect(pullEvents.map((e) => e.type)).toContain("model.completed");
    if (pullBridge.isOk()) {
      expect(pullBridge.value).toBe(pullEvents.length);
    }
  });

  it("propagates a ledger append failure as an err result", async () => {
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
    const result = await pipeUiMessageStreamToLedger({
      agentRunId: RUN,
      source: "harness",
      ledger: failingLedger,
      allocator: createInMemorySeqAllocator(),
      readable: readableFromChunks([
        { type: "text-start", id: "m1" },
        { type: "text-delta", id: "m1", delta: "x" },
      ]),
    });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("programmer_error");
    }
  });
});
