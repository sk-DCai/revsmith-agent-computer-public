// End-to-end smoke test for the shared turn loop using in-memory port fakes.
//
// The test must NOT import workflow, @workflow/ai, electron, next, convex,
// or better-sqlite3 (per the work-item guardrails). The AI SDK `ai` package
// is allowed because the loop's public types reference its `ModelMessage`,
// `UIMessage`, etc. shapes — but no AI SDK runtime call is made here.

import { describe, expect, it } from "vitest";
import type { ModelMessage, ToolSet, UIMessage } from "ai";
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
  Logger,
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
  readonly loadHistoryThrows?: Error;
  readonly loadAttachmentsThrows?: Error;
}

function fakeHistory(opts: FakeHistoryOptions = {}): HistoryProvider {
  return {
    loadHistory: async () => {
      if (opts.loadHistoryThrows) throw opts.loadHistoryThrows;
      return opts.seed ?? [];
    },
    loadInboundAttachments: async () => {
      if (opts.loadAttachmentsThrows) throw opts.loadAttachmentsThrows;
      return opts.attachments ?? [];
    },
  };
}

function fakeToolRegistry(
  toolNames: readonly string[] = [],
  throws?: Error,
): ToolRegistry {
  return {
    buildTools: async () => {
      if (throws) throw throws;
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

interface ProjectionRecord {
  readonly family: string;
  readonly input: unknown;
  readonly idempotencyKey: string;
}

function fakeProjectionWriter(): ProjectionWriter & {
  readonly records: readonly ProjectionRecord[];
} {
  const records: ProjectionRecord[] = [];
  const writer: ProjectionWriter = {
    writeMessageTimeline: async (input, idempotencyKey) => {
      records.push({
        family: "message_timeline",
        input,
        idempotencyKey,
      });
      return { ok: true, value: undefined };
    },
    writeTaskOrProject: async () => ({ ok: true, value: undefined }),
    writeArtifactMetadata: async () => ({ ok: true, value: undefined }),
    writeResultRefMetadata: async () => ({ ok: true, value: undefined }),
    writeApprovalOrInterrupt: async () => ({ ok: true, value: undefined }),
    writeAuditEvent: async () => ({ ok: true, value: undefined }),
    writeDeliveryOutbox: async () => ({ ok: true, value: undefined }),
    writeMemoryMutation: async () => ({ ok: true, value: undefined }),
  };
  return { ...writer, records };
}

interface FakeStreamWriterOptions {
  readonly uiMessages?: readonly UIMessage[];
  readonly stepCount?: number;
  readonly totalUsage?: { readonly inputTokens?: number; readonly outputTokens?: number };
  readonly capture?: (input: AgentStreamInput) => void;
  readonly throws?: Error;
}

function fakeStreamWriter(
  opts: FakeStreamWriterOptions = {},
): StreamWriter {
  return {
    runAgentStream: async (input): Promise<AgentStreamResult> => {
      opts.capture?.(input);
      if (opts.throws) throw opts.throws;
      // Exercise the prepareStep callback once so the loop's per-step
      // activeTools selector path is covered.
      if (input.prepareStep) {
        const decision = await input.prepareStep({
          stepNumber: 0,
          messages: input.messages,
          steps: [],
        });
        if (decision.activeTools && !Array.isArray(decision.activeTools)) {
          throw new Error("activeTools must be array");
        }
      }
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
        ...(opts.totalUsage ? { totalUsage: opts.totalUsage } : {}),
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

function fakeMemoryRead(throws?: Error): MemoryReadPort {
  return {
    recallDigest: async () => {
      if (throws) throw throws;
      return [{ text: "Previously discussed: Q2 plan", score: 0.8 }];
    },
    search: async () => [],
  };
}

interface MemoryUpsertRecord {
  readonly content: string;
}

function fakeMemoryWrite(): MemoryWritePort & {
  readonly records: readonly MemoryUpsertRecord[];
} {
  const records: MemoryUpsertRecord[] = [];
  const port: MemoryWritePort = {
    upsert: async ({ draft }) => {
      records.push({ content: draft.content });
      return { ok: true, value: undefined };
    },
  };
  return { ...port, records };
}

function fakeSkillContext(throws?: Error): SkillContextProvider {
  return {
    loadAvailableSkillsContext: async () => {
      if (throws) throw throws;
      return "Available skills:\n- example-skill";
    },
  };
}

function fakeEmployee(
  defaultModelId: string | undefined = "anthropic/claude-haiku",
  throws?: Error,
): EmployeeProvider {
  return {
    loadEmployeeRuntimeConfig: async () => {
      if (throws) throw throws;
      return {
        orgId: "org-1",
        employeeId: "emp-1",
        ...(defaultModelId ? { defaultModelId } : {}),
      };
    },
  };
}

function fakeDesignSystem(throws?: Error): DesignSystemProvider {
  return {
    loadDesignSystem: async () => {
      if (throws) throw throws;
      return null;
    },
  };
}

interface BillingRecord {
  readonly modelId: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

function fakeBilling(): BillingMeter & {
  readonly records: readonly BillingRecord[];
} {
  const records: BillingRecord[] = [];
  const meter: BillingMeter = {
    recordModelUsage: async ({ modelId, inputTokens, outputTokens }) => {
      records.push({
        modelId,
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      });
    },
  };
  return { ...meter, records };
}

interface ArtifactPromotionFake {
  readonly port: ArtifactPromotionPort;
  readonly promoted: readonly { readonly title: string }[];
}

function fakeArtifactPromotion(
  decision: ArtifactPromotionDecision = { kind: "skip", reason: "noop" },
): ArtifactPromotionFake {
  const promoted: { title: string }[] = [];
  const policy = {
    evaluate(_input: ArtifactPromotionEvaluationInput): ArtifactPromotionDecision {
      return decision;
    },
  };
  const port: ArtifactPromotionPort = {
    policy,
    promote: async ({ draft }) => {
      promoted.push({ title: draft.title });
      return { ok: true, value: undefined };
    },
  };
  return { port, promoted };
}

interface LoggerCall {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

function fakeLogger(): Logger & { readonly calls: readonly LoggerCall[] } {
  const calls: LoggerCall[] = [];
  const logger: Logger = {
    info: (message, context) => {
      calls.push({
        level: "info",
        message,
        ...(context !== undefined ? { context } : {}),
      });
    },
    warn: (message, context) => {
      calls.push({
        level: "warn",
        message,
        ...(context !== undefined ? { context } : {}),
      });
    },
    error: (message, context) => {
      calls.push({
        level: "error",
        message,
        ...(context !== undefined ? { context } : {}),
      });
    },
  };
  return { ...logger, calls };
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
    artifactPromotion:
      overrides.artifactPromotion ?? fakeArtifactPromotion().port,
    logger: overrides.logger ?? fakeLogger(),
    ...(overrides.promptBuilder ? { promptBuilder: overrides.promptBuilder } : {}),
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
  it("runs end-to-end with all ports and returns success", async () => {
    let captured: AgentStreamInput | undefined;
    const projection = fakeProjectionWriter();
    const billing = fakeBilling();
    const memWrite = fakeMemoryWrite();
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({
        capture: (input) => {
          captured = input;
        },
        totalUsage: { inputTokens: 123, outputTokens: 45 },
      }),
      toolRegistry: fakeToolRegistry(["tool_search", "tool_load", "ls"]),
      projectionWriter: projection,
      billing,
      memoryWrite: memWrite,
    });

    const result = await runAgentTurn(baseInput(), ports);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cancelled).toBe(false);
    if (result.value.cancelled) return;
    expect(result.value.stepCount).toBe(1);
    expect(result.value.projectedAssistantMessageIds).toEqual(["asst-1"]);

    expect(captured).toBeDefined();
    expect(captured?.modelId).toBe("anthropic/claude-haiku");
    expect(captured?.experimentalContext.orgId).toBe("org-1");
    expect(captured?.experimentalContext.employeeId).toBe("emp-1");
    expect(captured?.messages.length).toBeGreaterThanOrEqual(1);
    expect(captured?.messages[captured.messages.length - 1]?.role).toBe(
      "user",
    );
    expect(captured?.instructions).toContain("conv-1");

    // H1: projection writer was called for the assistant message.
    expect(projection.records).toHaveLength(1);
    expect(projection.records[0]?.family).toBe("message_timeline");

    // H1: billing meter received the token counts.
    expect(billing.records).toHaveLength(1);
    expect(billing.records[0]?.inputTokens).toBe(123);
    expect(billing.records[0]?.outputTokens).toBe(45);

    // H1 + memory extractor: no "Remember:" marker, so no memory upsert.
    expect(memWrite.records).toHaveLength(0);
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

  it("returns a cancelled result when cancellation fires AFTER stream (M2)", async () => {
    const cancel = fakeCancellation();
    let stage = 0;
    const streamWriter: StreamWriter = {
      runAgentStream: async () => {
        // Cancellation arrives between stream finish and post-stream check.
        cancel.setCancelled("post_stream");
        stage = 1;
        return {
          uiMessages: [],
          steps: [{}],
          finishReason: "stop",
        };
      },
    };
    const ports = buildPorts({ cancellation: cancel, streamWriter });
    const result = await runAgentTurn(baseInput(), ports);
    expect(stage).toBe(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cancelled).toBe(true);
    if (!result.value.cancelled) return;
    expect(result.value.reason).toBe("post_stream");
  });

  it("cancels prepareStep mid-stream by emptying activeTools (M2)", async () => {
    const cancel = fakeCancellation();
    let activeToolsArg: readonly string[] | undefined;
    const streamWriter: StreamWriter = {
      runAgentStream: async (input) => {
        cancel.setCancelled("during_step");
        const decision = await input.prepareStep!({
          stepNumber: 0,
          messages: input.messages,
          steps: [],
        });
        activeToolsArg = decision.activeTools;
        return {
          uiMessages: [],
          steps: [],
          finishReason: "stop",
        };
      },
    };
    const ports = buildPorts({
      cancellation: cancel,
      streamWriter,
      toolRegistry: fakeToolRegistry(["a", "b"]),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    expect(activeToolsArg).toEqual([]);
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

  it("returns validation error when EmployeeProvider throws (M2)", async () => {
    const ports = buildPorts({
      employee: fakeEmployee(undefined, new Error("convex transient")),
    });
    const input = baseInput();
    const noModelInput: RunAgentTurnInput = (() => {
      const copy: Record<string, unknown> = { ...input };
      delete copy.modelId;
      return copy as unknown as RunAgentTurnInput;
    })();
    const result = await runAgentTurn(noModelInput, ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
    expect(result.error.message).toContain("convex transient");
  });

  it("propagates history_unavailable when HistoryProvider throws", async () => {
    const ports = buildPorts({
      history: fakeHistory({ loadHistoryThrows: new Error("convex offline") }),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("history_unavailable");
    expect(result.error.message).toContain("convex offline");
  });

  it("propagates history_unavailable when loadInboundAttachments throws (M2)", async () => {
    const ports = buildPorts({
      history: fakeHistory({ loadAttachmentsThrows: new Error("storage 503") }),
    });
    const result = await runAgentTurn(
      baseInput({ hasAttachments: true }),
      ports,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("history_unavailable");
    expect(result.error.message).toContain("storage 503");
  });

  it("propagates model_stream_failed when StreamWriter throws", async () => {
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({ throws: new Error("provider 502") }),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("model_stream_failed");
  });

  it("invokes onToolStepFinish when a step reports tool calls", async () => {
    const observed: string[][] = [];
    const stream: StreamWriter = {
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

  it("logs (H2) when skillContext/designSystem/memoryRead throw", async () => {
    const logger = fakeLogger();
    const ports = buildPorts({
      skillContext: fakeSkillContext(new Error("skill offline")),
      designSystem: fakeDesignSystem(new Error("design offline")),
      memoryRead: fakeMemoryRead(new Error("rag offline")),
      logger,
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    const messages = logger.calls.map((c) => c.message);
    expect(messages.some((m) => m.includes("skillContext"))).toBe(true);
    expect(messages.some((m) => m.includes("designSystem"))).toBe(true);
    expect(messages.some((m) => m.includes("memoryRead"))).toBe(true);
  });

  it("uses an injected PromptBuilder (M1)", async () => {
    let captured: AgentStreamInput | undefined;
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({
        capture: (input) => {
          captured = input;
        },
      }),
      promptBuilder: {
        build: (input) => `CUSTOM PROMPT FOR ${input.conversationId}`,
      },
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    expect(captured?.instructions).toBe("CUSTOM PROMPT FOR conv-1");
  });

  it("tool_registry_failed when ToolRegistry throws (M2)", async () => {
    const ports = buildPorts({
      toolRegistry: fakeToolRegistry([], new Error("composio offline")),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("tool_registry_failed");
  });

  it("skips projection rows with empty uiMessage.id (M2)", async () => {
    const projection = fakeProjectionWriter();
    const logger = fakeLogger();
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({
        uiMessages: [
          {
            id: "",
            role: "assistant",
            parts: [{ type: "text", text: "no id" }],
          } as unknown as UIMessage,
        ],
      }),
      projectionWriter: projection,
      logger,
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cancelled).toBe(false);
    if (result.value.cancelled) return;
    expect(result.value.projectedAssistantMessageIds).toEqual([]);
    expect(projection.records).toHaveLength(0);
    expect(
      logger.calls.some((c) => c.message.includes("empty uiMessage.id")),
    ).toBe(true);
  });

  it("promotes artifact blocks when policy says promote (H1)", async () => {
    const promotion = fakeArtifactPromotion({
      kind: "promote",
      // The default promotion path lets the loop build the draft from the
      // candidate when the decision does not carry one. We omit `draft`
      // to exercise that branch.
    } as unknown as ArtifactPromotionDecision);
    const ports = buildPorts({
      artifactPromotion: promotion.port,
      streamWriter: fakeStreamWriter({
        uiMessages: [
          {
            id: "asst-art-1",
            role: "assistant",
            parts: [
              {
                type: "text",
                text:
                  'Here is the page: <artifact identifier="q2" type="text/html" title="Q2 Summary"><h1>Hi</h1></artifact>',
              },
            ],
          } as unknown as UIMessage,
        ],
      }),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    expect(promotion.promoted).toHaveLength(1);
    expect(promotion.promoted[0]?.title).toBe("Q2 Summary");
  });

  it("upserts memory when the prompt contains a Remember: marker (H1)", async () => {
    const memWrite = fakeMemoryWrite();
    const ports = buildPorts({ memoryWrite: memWrite });
    const result = await runAgentTurn(
      baseInput({ prompt: "Hello\nRemember: Q2 board meeting is May 6" }),
      ports,
    );
    expect(result.ok).toBe(true);
    expect(memWrite.records).toHaveLength(1);
    expect(memWrite.records[0]?.content).toContain("Q2 board meeting");
  });
});
