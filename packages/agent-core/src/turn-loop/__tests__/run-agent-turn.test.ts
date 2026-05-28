// End-to-end smoke test for the shared turn loop using in-memory port fakes.
//
// The test must NOT import workflow, @workflow/ai, electron, next, convex,
// or better-sqlite3 (per the work-item guardrails). The AI SDK `ai` package
// is allowed because the loop's public types reference its `ModelMessage`,
// `UIMessage`, etc. shapes — but no AI SDK runtime call is made here.

import { describe, expect, it } from "vitest";
import type { ModelMessage, ToolSet, UIMessage, UIMessageChunk } from "ai";
import { runAgentTurn } from "../run-agent-turn.js";
import type {
  AgentStreamInput,
  AgentStreamResult,
  ArtifactPromotionPort,
  BillingMeter,
  Cancellation,
  DesignSystemProvider,
  EmployeeProvider,
  HistoryProvider,
  MemoryReadPort,
  MemoryWritePort,
  ProjectionWriter,
  RunAgentTurnInput,
  RunAgentTurnPorts,
  RuntimeMetadata,
  SkillContextProvider,
  StreamWriter,
  ToolRegistry,
} from "../types.js";
import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
} from "../../artifact-promotion/artifact-promotion-policy.js";

// ---------------------------------------------------------------------------
// In-memory port fakes
// ---------------------------------------------------------------------------

interface FakeHistoryOptions {
  readonly seed?: readonly ModelMessage[];
  readonly attachments?: readonly {
    readonly fileId: string;
    readonly filename: string;
    readonly mimeType: string;
    readonly hash: string;
    readonly signedUrl: string;
  }[];
}

function fakeHistory(opts: FakeHistoryOptions = {}): HistoryProvider {
  return {
    loadHistory: async () => opts.seed ?? [],
    loadInboundAttachments: async () => opts.attachments ?? [],
  };
}

function fakeToolRegistry(toolNames: readonly string[] = []): ToolRegistry {
  return {
    buildTools: async () => {
      const tools: Record<string, unknown> = {};
      for (const name of toolNames) {
        tools[name] = {
          description: `noop tool ${name}`,
          inputSchema: undefined,
          execute: async () => ({ ok: true }),
        };
      }
      return tools as unknown as ToolSet;
    },
  };
}

function fakeProjectionWriter(): ProjectionWriter {
  // The turn loop never calls these in this happy-path test — the runtime
  // wrapper owns the projection writer. Provide no-op shims so the type
  // check is satisfied if a future code path starts using it.
  const okVoid = async () => ({ ok: true as const, value: undefined });
  return {
    writeMessageTimeline: okVoid,
    writeTaskOrProject: okVoid,
    writeArtifactMetadata: okVoid,
    writeResultRefMetadata: okVoid,
    writeApprovalOrInterrupt: okVoid,
    writeAuditEvent: okVoid,
    writeDeliveryOutbox: okVoid,
  };
}

interface FakeStreamWriterOptions {
  readonly uiMessages?: readonly UIMessage[];
  readonly stepCount?: number;
  readonly capture?: (input: AgentStreamInput) => void;
}

function fakeStreamWriter(
  opts: FakeStreamWriterOptions = {},
): StreamWriter {
  return {
    getWritable(): WritableStream<UIMessageChunk> {
      // A no-op writable. The loop never writes here directly; the runtime
      // wrapper's `runAgentStream` would, but our fake skips that.
      return new WritableStream<UIMessageChunk>({
        write: () => {},
      });
    },
    runAgentStream: async (input): Promise<AgentStreamResult> => {
      opts.capture?.(input);
      // Exercise the prepareStep callback once so the loop's per-step
      // activeTools selector path is covered.
      if (input.prepareStep) {
        const decision = await input.prepareStep({
          stepNumber: 0,
          messages: input.messages,
          steps: [],
        });
        // Confirm activeTools is an array (or absent on cancellation).
        if (decision.activeTools && !Array.isArray(decision.activeTools)) {
          throw new Error("activeTools must be array");
        }
      }
      // Fire one fake step-finish so the option callback path is covered.
      if (input.onStepFinish) {
        await input.onStepFinish({
          text: "hello",
          toolCalls: [],
          toolResults: [],
        });
      }
      return {
        uiMessages:
          opts.uiMessages ??
          ([
            {
              id: "asst-1",
              role: "assistant",
              parts: [{ type: "text", text: "Hello!" }],
            } as unknown as UIMessage,
          ] as readonly UIMessage[]),
        steps: new Array<unknown>(opts.stepCount ?? 1).fill({}),
        finishReason: "stop",
      };
    },
  };
}

function fakeRuntimeMetadata(runId = "run-1"): RuntimeMetadata {
  return { getRunId: () => runId };
}

function fakeCancellation(initial = false): Cancellation & {
  setCancelled: (reason: string) => void;
} {
  let cancelled = initial;
  let reason: string | null = null;
  return {
    setCancelled(r) {
      cancelled = true;
      reason = r;
    },
    isCancelled: async () => cancelled,
    getReason: async () => reason,
  };
}

function fakeMemoryRead(): MemoryReadPort {
  return {
    recallDigest: async () => [
      { text: "Previously discussed: Q2 plan", score: 0.8 },
    ],
    search: async () => [],
  };
}

function fakeMemoryWrite(): MemoryWritePort {
  return {
    upsert: async () => ({ ok: true, value: undefined }),
  };
}

function fakeSkillContext(): SkillContextProvider {
  return {
    loadAvailableSkillsContext: async () =>
      "Available skills:\n- example-skill",
  };
}

function fakeEmployee(defaultModelId = "anthropic/claude-haiku"): EmployeeProvider {
  return {
    loadEmployeeRuntimeConfig: async () => ({
      orgId: "org-1",
      employeeId: "emp-1",
      defaultModelId,
    }),
  };
}

function fakeDesignSystem(): DesignSystemProvider {
  return {
    loadDesignSystem: async () => null,
  };
}

function fakeBilling(): BillingMeter {
  return {
    recordModelUsage: async () => {},
  };
}

function fakeArtifactPromotion(): ArtifactPromotionPort {
  const policy = {
    evaluate(
      _input: ArtifactPromotionEvaluationInput,
    ): ArtifactPromotionDecision {
      return { kind: "skip", reason: "noop" };
    },
  };
  return {
    policy,
    promote: async () => ({ ok: true, value: undefined }),
  };
}

function buildPorts(
  overrides: Partial<RunAgentTurnPorts> = {},
): RunAgentTurnPorts {
  return {
    history: overrides.history ?? fakeHistory(),
    toolRegistry: overrides.toolRegistry ?? fakeToolRegistry(),
    projectionWriter: overrides.projectionWriter ?? fakeProjectionWriter(),
    streamWriter: overrides.streamWriter ?? fakeStreamWriter(),
    runtimeMetadata: overrides.runtimeMetadata ?? fakeRuntimeMetadata(),
    cancellation: overrides.cancellation ?? fakeCancellation(),
    memoryRead: overrides.memoryRead ?? fakeMemoryRead(),
    memoryWrite: overrides.memoryWrite ?? fakeMemoryWrite(),
    skillContext: overrides.skillContext ?? fakeSkillContext(),
    employee: overrides.employee ?? fakeEmployee(),
    designSystem: overrides.designSystem ?? fakeDesignSystem(),
    billing: overrides.billing ?? fakeBilling(),
    artifactPromotion: overrides.artifactPromotion ?? fakeArtifactPromotion(),
  };
}

function baseInput(overrides: Partial<RunAgentTurnInput> = {}): RunAgentTurnInput {
  return {
    orgId: "org-1",
    employeeId: "emp-1",
    conversationId: "conv-1",
    inputMessageId: "msg-in-1",
    prompt: "Hello there",
    hasAttachments: false,
    modelId: "anthropic/claude-haiku",
    agentRunId: "run-1",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runAgentTurn", () => {
  it("runs end-to-end with all 13 ports and returns success", async () => {
    let captured: AgentStreamInput | undefined;
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({
        capture: (input) => {
          captured = input;
        },
      }),
      toolRegistry: fakeToolRegistry(["tool_search", "tool_load", "ls"]),
    });

    const result = await runAgentTurn(baseInput(), ports);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cancelled).toBe(false);
    if (result.value.cancelled) return;
    expect(result.value.stepCount).toBe(1);
    expect(result.value.persistedAssistantMessageIds).toEqual(["asst-1"]);

    // The loop hands the captured input to the stream writer; verify
    // identity context and seed messages line up.
    expect(captured).toBeDefined();
    expect(captured?.modelId).toBe("anthropic/claude-haiku");
    expect(captured?.experimentalContext.orgId).toBe("org-1");
    expect(captured?.experimentalContext.employeeId).toBe("emp-1");
    expect(captured?.messages.length).toBeGreaterThanOrEqual(1);
    expect(captured?.messages[captured.messages.length - 1]?.role).toBe(
      "user",
    );
    // The instructions should mention the conversation id.
    expect(captured?.instructions).toContain("conv-1");
  });

  it("returns a cancelled result when cancellation fires before stream", async () => {
    const cancel = fakeCancellation();
    cancel.setCancelled("user_cancel");
    const ports = buildPorts({ cancellation: cancel });

    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cancelled).toBe(true);
    if (!result.value.cancelled) return;
    expect(result.value.reason).toBe("user_cancel");
  });

  it("returns validation error on bad input", async () => {
    const ports = buildPorts();
    const bad = { ...baseInput(), orgId: "" } as RunAgentTurnInput;
    const result = await runAgentTurn(bad, ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("falls back to employee defaultModelId when modelId is not supplied", async () => {
    let captured: AgentStreamInput | undefined;
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({
        capture: (input) => {
          captured = input;
        },
      }),
      employee: fakeEmployee("openai/gpt-test"),
    });
    const input = baseInput();
    const noModelInput: RunAgentTurnInput = (() => {
      const copy: Record<string, unknown> = { ...input };
      delete copy.modelId;
      return copy as unknown as RunAgentTurnInput;
    })();
    const result = await runAgentTurn(noModelInput, ports);
    expect(result.ok).toBe(true);
    expect(captured?.modelId).toBe("openai/gpt-test");
  });

  it("propagates history_unavailable when HistoryProvider throws", async () => {
    const ports = buildPorts({
      history: {
        loadHistory: async () => {
          throw new Error("convex offline");
        },
        loadInboundAttachments: async () => [],
      },
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("history_unavailable");
    expect(result.error.message).toContain("convex offline");
  });

  it("propagates model_stream_failed when StreamWriter throws", async () => {
    const ports = buildPorts({
      streamWriter: {
        getWritable: () =>
          new WritableStream<UIMessageChunk>({ write: () => {} }),
        runAgentStream: async () => {
          throw new Error("provider 502");
        },
      },
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("model_stream_failed");
  });

  it("invokes onToolStepFinish when a step reports tool calls", async () => {
    const observed: string[][] = [];
    const stream: StreamWriter = {
      getWritable: () =>
        new WritableStream<UIMessageChunk>({ write: () => {} }),
      runAgentStream: async (input) => {
        if (input.onStepFinish) {
          await input.onStepFinish({
            text: "",
            toolCalls: [{ toolName: "tool_search" }, { toolName: "tool_load" }],
            toolResults: [],
          });
        }
        return {
          uiMessages: [],
          steps: [{}],
          finishReason: "stop",
        };
      },
    };
    const ports = buildPorts({
      streamWriter: stream,
      toolRegistry: fakeToolRegistry(["tool_search", "tool_load"]),
    });
    const result = await runAgentTurn(baseInput(), ports, {
      onToolStepFinish: async (names) => {
        observed.push([...names]);
      },
    });
    expect(result.ok).toBe(true);
    expect(observed).toEqual([["tool_search", "tool_load"]]);
  });
});
