import type {
  LanguageModelUsage,
  ProviderMetadata,
  TextStreamPart,
  ToolSet,
} from "ai";
import { type Result, err, ok } from "neverthrow";
import { describe, expect, it } from "vitest";
import {
  type HostCanonicalStore,
  type HostHotStore,
  type HostLease,
  type HostLeaseLostError,
  type HostRuntimeAdapter,
  type HostStepLedger,
  type HostStreamSink,
  runAgentTurnHost,
} from "../runtime/run-agent-turn-host.js";
import { AgentRunIdSchema } from "../runtime/run-config.js";
import { createFullStreamNormalizer } from "./full-stream-normalizer.js";
import {
  type StepLedgerPart,
  StepLedgerPartSchema,
} from "./step-ledger-part.js";

const RUN = AgentRunIdSchema.parse("run_host_b1");

// ---------------------------------------------------------------------------
// AI SDK `fullStream` part fixtures. Hand-built `TextStreamPart` values — the
// normalizer is a pure mapper, so we feed the parts directly rather than
// driving a model. The casts narrow our minimal literals to the (large)
// `TextStreamPart` union without restating every optional field.
// ---------------------------------------------------------------------------

function part(p: unknown): TextStreamPart<ToolSet> {
  return p as TextStreamPart<ToolSet>;
}

const USAGE: LanguageModelUsage = {
  inputTokens: 120,
  inputTokenDetails: {
    noCacheTokens: 120,
    cacheReadTokens: undefined,
    cacheWriteTokens: undefined,
  },
  outputTokens: 45,
  outputTokenDetails: { textTokens: 45, reasoningTokens: undefined },
  totalTokens: 165,
};

const PROVIDER_META: ProviderMetadata = {
  "codex-app-server": { threadId: "th_1", turnId: "tn_1" },
};

function drain(
  parts: readonly TextStreamPart<ToolSet>[],
  initialStepSeq?: number,
): StepLedgerPart[] {
  const normalizer = createFullStreamNormalizer({
    ...(initialStepSeq !== undefined ? { initialStepSeq } : {}),
  });
  const out: StepLedgerPart[] = [];
  for (const p of parts) {
    out.push(...normalizer.accept(p));
  }
  return out;
}

describe("createFullStreamNormalizer", () => {
  it("sequences MULTIPLE tool calls within a SINGLE AI SDK step", () => {
    // One step, two provider-executed tool calls, each with a result. The
    // normalizer must emit ordered parts on the SAME stepSeq with monotonic
    // partSeq — proving it does not assume one tool call per step.
    const parts = [
      part({ type: "start" }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-call",
        toolCallId: "call_a",
        toolName: "search",
        input: { q: "alpha" },
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "tool-call",
        toolCallId: "call_b",
        toolName: "fetch",
        input: { url: "https://x" },
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "tool-result",
        toolCallId: "call_a",
        toolName: "search",
        input: { q: "alpha" },
        output: "alpha-result",
        dynamic: true,
      }),
      part({
        type: "tool-result",
        toolCallId: "call_b",
        toolName: "fetch",
        input: { url: "https://x" },
        output: { ok: true },
        dynamic: true,
      }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "tool-calls",
        rawFinishReason: "tool_use",
        providerMetadata: PROVIDER_META,
      }),
    ];

    const result = drain(parts);

    // Every emitted part is on step 0 and partSeq is strictly increasing.
    // 2 intents + (output, completed) x2 + step_finished = 7 parts.
    expect(result.every((p) => p.stepSeq === 0)).toBe(true);
    expect(result.map((p) => p.partSeq)).toEqual([0, 1, 2, 3, 4, 5, 6]);

    // Ordered kinds: two intents (a, b), then output+completed for a, then
    // output+completed for b, then step_finished.
    expect(result.map((p) => p.kind)).toEqual([
      "tool_intent",
      "tool_intent",
      "tool_output",
      "tool_completed",
      "tool_output",
      "tool_completed",
      "step_finished",
    ]);

    // Tool ids are preserved and the two calls are distinguished.
    const intents = result.filter((p) => p.kind === "tool_intent");
    expect(intents.map((p) => (p as { toolCallId: string }).toolCallId)).toEqual([
      "call_a",
      "call_b",
    ]);

    // Provider-executed / dynamic correlation flags are carried through.
    expect(
      intents.every(
        (p) =>
          (p as { providerExecuted: boolean }).providerExecuted === true &&
          (p as { dynamic: boolean }).dynamic === true,
      ),
    ).toBe(true);

    // The two tool_output parts correlate to the right calls in order.
    const outputs = result.filter((p) => p.kind === "tool_output");
    expect(outputs.map((p) => (p as { toolCallId: string }).toolCallId)).toEqual([
      "call_a",
      "call_b",
    ]);

    // Every emitted part validates against the canonical step-ledger schema.
    for (const p of result) {
      expect(StepLedgerPartSchema.safeParse(p).success).toBe(true);
    }
  });

  it("maps text/reasoning deltas to overlay parts and drops pure markers", () => {
    const parts = [
      part({ type: "start" }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-start", id: "m1" }),
      part({ type: "text-delta", id: "m1", text: "Hello " }),
      part({ type: "reasoning-start", id: "r1" }),
      part({ type: "reasoning-delta", id: "r1", text: "thinking..." }),
      part({ type: "reasoning-end", id: "r1" }),
      part({ type: "text-delta", id: "m1", text: "world" }),
      part({ type: "text-end", id: "m1" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "stop",
        providerMetadata: undefined,
      }),
    ];

    const result = drain(parts);

    // text-start/end + reasoning-start/end produce NO durable part.
    expect(result.map((p) => p.kind)).toEqual([
      "model_delta",
      "reasoning_delta",
      "model_delta",
      "step_finished",
    ]);

    const deltas = result.filter((p) => p.kind === "model_delta");
    expect(deltas.map((p) => (p as { preview: string }).preview)).toEqual([
      "Hello ",
      "world",
    ]);
    expect(deltas.every((p) => (p as { messageId: string }).messageId === "m1")).toBe(
      true,
    );

    const reasoning = result.find((p) => p.kind === "reasoning_delta");
    expect((reasoning as { preview: string }).preview).toBe("thinking...");
    expect((reasoning as { messageId: string }).messageId).toBe("r1");
  });

  it("emits a step_finished part carrying finishReason + usage + providerMetadata", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-delta", id: "m1", text: "done" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "stop",
        providerMetadata: PROVIDER_META,
      }),
    ];

    const result = drain(parts);
    const finished = result.find((p) => p.kind === "step_finished");
    expect(finished).toBeDefined();
    const f = finished as Extract<StepLedgerPart, { kind: "step_finished" }>;
    expect(f.finishReason).toBe("stop");
    expect(f.usage).toEqual({ inputTokens: 120, outputTokens: 45, totalTokens: 165 });
    expect(f.providerMetadata).toEqual(PROVIDER_META);
    expect(StepLedgerPartSchema.safeParse(f).success).toBe(true);
  });

  it("advances stepSeq across multiple steps and resets partSeq per step", () => {
    const parts = [
      part({ type: "start" }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-call",
        toolCallId: "c1",
        toolName: "t",
        input: {},
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "tool-calls",
        rawFinishReason: "tool_use",
        providerMetadata: undefined,
      }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-delta", id: "m2", text: "final" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "stop",
        providerMetadata: undefined,
      }),
    ];

    const result = drain(parts);
    const step0 = result.filter((p) => p.stepSeq === 0);
    const step1 = result.filter((p) => p.stepSeq === 1);
    expect(step0.map((p) => p.kind)).toEqual(["tool_intent", "step_finished"]);
    expect(step1.map((p) => p.kind)).toEqual(["model_delta", "step_finished"]);
    // partSeq resets at each step.
    expect(step0.map((p) => p.partSeq)).toEqual([0, 1]);
    expect(step1.map((p) => p.partSeq)).toEqual([0, 1]);
  });

  it("honors initialStepSeq for a resuming host (resume cursor + 1)", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-delta", id: "m1", text: "resumed" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "stop",
        providerMetadata: undefined,
      }),
    ];
    const result = drain(parts, 32);
    expect(result.every((p) => p.stepSeq === 32)).toBe(true);
  });

  it("maps tool-error and tool-output-denied to tool_failed", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-error",
        toolCallId: "c1",
        toolName: "t",
        input: {},
        error: new Error("boom"),
        dynamic: true,
      }),
      part({
        type: "tool-output-denied",
        toolCallId: "c2",
        toolName: "t",
      }),
    ];
    const result = drain(parts);
    expect(result.map((p) => p.kind)).toEqual(["tool_failed", "tool_failed"]);
    const first = result[0] as Extract<StepLedgerPart, { kind: "tool_failed" }>;
    expect(first.code).toBe("tool_error");
    expect(first.message).toContain("boom");
    const second = result[1] as Extract<StepLedgerPart, { kind: "tool_failed" }>;
    expect(second.code).toBe("tool_output_denied");
  });

  it("maps a preliminary tool-result to output-only (no completion)", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-result",
        toolCallId: "c1",
        toolName: "t",
        input: {},
        output: "partial",
        preliminary: true,
        dynamic: true,
      }),
    ];
    const result = drain(parts);
    expect(result.map((p) => p.kind)).toEqual(["tool_output"]);
  });
});

// ---------------------------------------------------------------------------
// Host adapter composition skeleton.
// ---------------------------------------------------------------------------

function makeLease(held: boolean): {
  lease: HostLease;
  released: { value: boolean };
} {
  const released = { value: false };
  const lease: HostLease = {
    isHeld: async () => held,
    heartbeat: async () => ok(undefined),
    release: async () => {
      released.value = true;
    },
  };
  return { lease, released };
}

const hotStore: HostHotStore = { kind: "sqlite" };
const canonicalStore: HostCanonicalStore = { kind: "convex" };
const stepLedger: HostStepLedger = {
  appendStepParts: async () => ok(undefined),
  getResumeStepSeq: async () => null,
};
const streamSink: HostStreamSink = { emit: () => {} };
const runtimeAdapter: HostRuntimeAdapter = { kind: "ai-sdk", tools: {} };

interface FakeTurnInput {
  readonly prompt: string;
}
interface FakeTurnPorts {
  readonly tag: "ports";
}
interface FakeTurnResult {
  readonly stepCount: number;
}
interface FakeTurnError {
  readonly kind: "boom";
}

describe("runAgentTurnHost composition skeleton", () => {
  it("delegates to the injected runTurn and releases the lease", async () => {
    const { lease, released } = makeLease(true);
    let delegated = false;
    const runTurn = async (
      input: FakeTurnInput,
      ports: FakeTurnPorts,
    ): Promise<Result<FakeTurnResult, FakeTurnError>> => {
      delegated = true;
      expect(input.prompt).toBe("hi");
      expect(ports.tag).toBe("ports");
      return ok({ stepCount: 3 });
    };

    const result = await runAgentTurnHost<
      FakeTurnInput,
      FakeTurnPorts,
      FakeTurnResult,
      FakeTurnError
    >({
      agentRunId: RUN,
      hotStore,
      canonicalStore,
      lease,
      stepLedger,
      streamSink,
      runtimeAdapter,
      tools: {},
      runTurn,
      turnInput: { prompt: "hi" },
      turnPorts: { tag: "ports" },
    });

    expect(delegated).toBe(true);
    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap()).toEqual({ stepCount: 3 });
    expect(released.value).toBe(true);
  });

  it("refuses to run and returns lease_lost when the lease is not held", async () => {
    const { lease } = makeLease(false);
    let delegated = false;
    const runTurn = async (): Promise<Result<FakeTurnResult, FakeTurnError>> => {
      delegated = true;
      return ok({ stepCount: 0 });
    };

    const result = await runAgentTurnHost<
      FakeTurnInput,
      FakeTurnPorts,
      FakeTurnResult,
      FakeTurnError
    >({
      agentRunId: RUN,
      hotStore,
      canonicalStore,
      lease,
      stepLedger,
      streamSink,
      runtimeAdapter,
      tools: {},
      runTurn,
      turnInput: { prompt: "hi" },
      turnPorts: { tag: "ports" },
    });

    expect(delegated).toBe(false);
    expect(result.isErr()).toBe(true);
    const error = result._unsafeUnwrapErr() as HostLeaseLostError;
    expect(error.kind).toBe("lease_lost");
  });

  it("releases the lease even when the delegated turn errors", async () => {
    const { lease, released } = makeLease(true);
    const runTurn = async (): Promise<Result<FakeTurnResult, FakeTurnError>> =>
      err({ kind: "boom" });

    const result = await runAgentTurnHost<
      FakeTurnInput,
      FakeTurnPorts,
      FakeTurnResult,
      FakeTurnError
    >({
      agentRunId: RUN,
      hotStore,
      canonicalStore,
      lease,
      stepLedger,
      streamSink,
      runtimeAdapter,
      tools: {},
      runTurn,
      turnInput: { prompt: "hi" },
      turnPorts: { tag: "ports" },
    });

    expect(result.isErr()).toBe(true);
    expect(released.value).toBe(true);
  });
});
