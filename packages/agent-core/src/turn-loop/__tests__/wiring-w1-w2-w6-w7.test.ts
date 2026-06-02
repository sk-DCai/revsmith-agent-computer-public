// W1/W2/W6/W7 wiring tests — verify the four wires now live in the turn loop.
//
// These exercise the shared default prompt builder (W1), tier-based model
// routing (W2), context-window compaction hooks (W6), and the real subagent
// runner + spawn tool (W7) directly and through `runAgentTurn`.

import type { ModelMessage, ToolSet, UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
  DURABLE_MEMORY_PROMPT_HEADER,
  RECENT_EVIDENCE_PROMPT_HEADER,
} from "../../prompts/memory-context-prompt.js";
import { createDefaultCompactionHooks } from "../context-compaction.js";
import { createDefaultPromptBuilder } from "../default-prompt-builder.js";
import {
  requiredMediaKindsFromAttachments,
  resolveTurnModelId,
} from "../resolve-turn-model.js";
import { runAgentTurn } from "../run-agent-turn.js";
import {
  createSpawnSubagentTool,
  createSubagentRunner,
  SPAWN_SUBAGENT_TOOL_NAME,
} from "../subagent-runner.js";
import type {
  AgentStreamInput,
  AgentStreamResult,
  RunAgentTurnInput,
  RunAgentTurnPorts,
  StreamWriter,
  ToolRegistry,
} from "../types.js";

// ---------------------------------------------------------------------------
// Minimal in-memory ports (a trimmed copy of run-agent-turn.test.ts helpers).
// ---------------------------------------------------------------------------

function fakeStreamWriter(opts: {
  readonly capture?: (input: AgentStreamInput) => void;
  readonly uiMessages?: readonly UIMessage[];
  readonly exercisePrepareStep?: boolean;
}): StreamWriter {
  return {
    runAgentStream: async (input): Promise<AgentStreamResult> => {
      opts.capture?.(input);
      if (opts.exercisePrepareStep && input.prepareStep) {
        await input.prepareStep({
          stepNumber: 0,
          messages: input.messages,
          steps: [],
        });
      }
      return {
        uiMessages:
          opts.uiMessages ??
          ([
            {
              id: "asst-1",
              role: "assistant",
              parts: [{ type: "text", text: "ok" }],
            } as unknown as UIMessage,
          ] as readonly UIMessage[]),
        steps: [{}],
        finishReason: "stop",
      };
    },
  };
}

function fakeToolRegistry(toolNames: readonly string[] = []): ToolRegistry {
  return {
    buildTools: async () => {
      const tools: Record<string, unknown> = {};
      for (const name of toolNames) {
        tools[name] = {
          description: `noop ${name}`,
          inputSchema: undefined,
          execute: async () => ({ ok: true }),
        };
      }
      return tools as unknown as ToolSet;
    },
  };
}

function buildPorts(
  overrides: Partial<RunAgentTurnPorts> = {},
): RunAgentTurnPorts {
  return {
    history: overrides.history ?? {
      loadHistory: async () => [],
      loadInboundAttachments: async () => [],
    },
    toolRegistry: overrides.toolRegistry ?? fakeToolRegistry(),
    projectionWriter:
      overrides.projectionWriter ??
      ({
        writeMessageTimeline: async () => ({ ok: true, value: undefined }),
        writeTaskOrProject: async () => ({ ok: true, value: undefined }),
        writeArtifactMetadata: async () => ({ ok: true, value: undefined }),
        writeResultRefMetadata: async () => ({ ok: true, value: undefined }),
        writeApprovalOrInterrupt: async () => ({ ok: true, value: undefined }),
        writeAuditEvent: async () => ({ ok: true, value: undefined }),
        writeDeliveryOutbox: async () => ({ ok: true, value: undefined }),
        writeMemoryMutation: async () => ({ ok: true, value: undefined }),
      } as RunAgentTurnPorts["projectionWriter"]),
    streamWriter: overrides.streamWriter ?? fakeStreamWriter({}),
    runtimeMetadata: overrides.runtimeMetadata ?? {
      getRunId: () => "run-1",
    },
    cancellation: overrides.cancellation ?? {
      isCancelled: async () => false,
      getReason: async () => null,
    },
    memoryRead: overrides.memoryRead ?? {
      recallDigest: async () => [],
      search: async () => [],
    },
    memoryWrite: overrides.memoryWrite ?? {
      upsert: async () => ({ ok: true, value: undefined }),
    },
    skillContext: overrides.skillContext ?? {
      loadAvailableSkillsContext: async () => null,
    },
    employee: overrides.employee ?? {
      loadEmployeeRuntimeConfig: async () => ({
        orgId: "org-1",
        employeeId: "emp-1",
      }),
    },
    designSystem: overrides.designSystem ?? {
      loadDesignSystem: async () => null,
    },
    billing: overrides.billing ?? {
      recordModelUsage: async () => {},
    },
    artifactPromotion: overrides.artifactPromotion ?? {
      policy: { evaluate: () => ({ kind: "skip", reason: "noop" }) },
      promote: async () => ({ ok: true, value: undefined }),
    },
    logger: overrides.logger ?? {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    ...(overrides.promptBuilder ? { promptBuilder: overrides.promptBuilder } : {}),
    ...(overrides.assembleContextHooks
      ? { assembleContextHooks: overrides.assembleContextHooks }
      : {}),
  };
}

function baseInput(overrides: Partial<RunAgentTurnInput> = {}): RunAgentTurnInput {
  return {
    orgId: "org-1",
    employeeId: "emp-1",
    conversationId: "conv-1",
    inputMessageId: "msg-in-1",
    prompt: "Hello",
    hasAttachments: false,
    modelId: "anthropic/claude-haiku-4-5-20251001",
    agentRunId: "run-1",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// W1 — rich default prompt builder
// ---------------------------------------------------------------------------

describe("W1 — createDefaultPromptBuilder", () => {
  it("assembles base rules + memory blocks via buildSystemPrompt", async () => {
    const builder = createDefaultPromptBuilder();
    const prompt = await builder.build({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      userPrompt: "hi",
      digestSnippets: [
        { text: "Acme prefers spreadsheets", score: 0.9 },
        {
          kind: "evidence",
          text: "Earlier today user mentioned the Q3 budget.",
          title: "Q3 budget",
          score: 1.2,
          evidenceKind: "message",
          sourceRefs: [{ kind: "message", id: "m1" }],
        },
      ],
      designSystem: null,
      skillContextSection: null,
    });
    expect(prompt).toContain("You are an AI employee assisting an operator");
    expect(prompt).toContain("Employee: emp-1.");
    expect(prompt).toContain("Conversation: conv-1.");
    expect(prompt).toContain(DURABLE_MEMORY_PROMPT_HEADER);
    expect(prompt).toContain("- Acme prefers spreadsheets");
    expect(prompt).toContain(RECENT_EVIDENCE_PROMPT_HEADER);
  });

  it("prepends the skill-context section as a header", async () => {
    const builder = createDefaultPromptBuilder();
    const prompt = await builder.build({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      userPrompt: "hi",
      digestSnippets: [],
      designSystem: null,
      skillContextSection: "Available skills:\n- demo-skill",
    });
    expect(prompt.indexOf("Available skills:")).toBeLessThan(
      prompt.indexOf("You are an AI employee"),
    );
  });

  it("is the default the loop uses when no promptBuilder is supplied", async () => {
    let captured: AgentStreamInput | undefined;
    const ports = buildPorts({
      streamWriter: fakeStreamWriter({ capture: (i) => (captured = i) }),
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    expect(captured?.instructions).toContain("Conversation: conv-1.");
  });
});

// ---------------------------------------------------------------------------
// W2 — tier-based model routing
// ---------------------------------------------------------------------------

describe("W2 — resolveTurnModelId", () => {
  it("honors a valid hinted model (caller-wins)", () => {
    expect(
      resolveTurnModelId({
        hintedModelId: "anthropic/claude-haiku-4-5-20251001",
        attachments: [],
      }),
    ).toBe("anthropic/claude-haiku-4-5-20251001");
  });

  it("falls back to the chat-tier default when no hint is supplied", () => {
    expect(
      resolveTurnModelId({ hintedModelId: undefined, attachments: [] }),
    ).toBe("anthropic/claude-sonnet-4-6");
  });

  it("derives required media kinds from attachments", () => {
    expect(
      requiredMediaKindsFromAttachments([
        {
          fileId: "f1",
          filename: "a.png",
          mimeType: "image/png",
          hash: "h",
          signedUrl: "https://x/a.png",
        },
        {
          fileId: "f2",
          filename: "b.wav",
          mimeType: "audio/wav",
          hash: "h",
          signedUrl: "https://x/b.wav",
        },
      ]).sort(),
    ).toEqual(["audio", "image"]);
  });

  it("drops a hint that cannot ingest required media and picks a capable model", () => {
    // xiaomi/mimo-v2.5-pro has NO media capability; an image attachment forces a
    // fallback to a capable model.
    const resolved = resolveTurnModelId({
      hintedModelId: "xiaomi/mimo-v2.5-pro",
      attachments: [
        {
          fileId: "f1",
          filename: "a.png",
          mimeType: "image/png",
          hash: "h",
          signedUrl: "https://x/a.png",
        },
      ],
    });
    expect(resolved).not.toBe("xiaomi/mimo-v2.5-pro");
    expect(resolved.startsWith("anthropic/claude-sonnet-")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// W6 — context-window compaction
// ---------------------------------------------------------------------------

describe("W6 — context compaction hooks", () => {
  it("returns messages unchanged below the token threshold", () => {
    const hooks = createDefaultCompactionHooks();
    const messages: ModelMessage[] = [
      { role: "user", content: "short" },
      { role: "assistant", content: "ok" },
    ];
    expect(hooks.compactMessages?.(messages, {})).toBe(messages);
  });

  it("prunes when the estimated tokens exceed the trigger", () => {
    const hooks = createDefaultCompactionHooks();
    // ~120k chars => ~30k tokens per message; 40 messages => ~1.2M tokens, well
    // over the 80k trigger.
    const big = "x".repeat(120_000);
    const messages: ModelMessage[] = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: big,
    }));
    const out = hooks.compactMessages?.(messages, {}) ?? messages;
    expect(out.length).toBeLessThan(messages.length);
  });

  it("the loop invokes the hooks in prepareStep when supplied", async () => {
    let compactCalled = 0;
    const ports = buildPorts({
      toolRegistry: fakeToolRegistry(["tool_search", "tool_load"]),
      streamWriter: fakeStreamWriter({ exercisePrepareStep: true }),
      assembleContextHooks: {
        compactMessages: (messages) => {
          compactCalled += 1;
          return messages;
        },
      },
    });
    const result = await runAgentTurn(baseInput(), ports);
    expect(result.ok).toBe(true);
    expect(compactCalled).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// W7 — subagents
// ---------------------------------------------------------------------------

describe("W7 — subagent runner + spawn tool", () => {
  it("runs a nested turn and returns a SubagentResult envelope", async () => {
    const runner = createSubagentRunner({
      parentPorts: buildPorts({
        streamWriter: fakeStreamWriter({}),
      }),
      base: {
        orgId: "org-1",
        employeeId: "emp-1",
        conversationId: "conv-1",
        modelId: "anthropic/claude-haiku-4-5-20251001",
      },
      now: () => 1000,
    });
    const result = await runner({
      parentAgentRunId: "run-1",
      instructions: "summarize the deal",
      allowedToolNames: [],
      inheritedRefIds: ["ref_1"],
      expectedOutput: "a summary",
    } as never);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.summary).toContain("Subagent completed");
      expect(result.value.resultRefIds).toEqual(["ref_1"]);
      expect(result.value.terminated).toBe(false);
    }
  });

  it("scopes the child's tools to allowedToolNames and strips spawn", async () => {
    let childToolNames: readonly string[] = [];
    const parentPorts = buildPorts({
      toolRegistry: fakeToolRegistry(["read", "write", SPAWN_SUBAGENT_TOOL_NAME]),
      streamWriter: {
        runAgentStream: async (input) => {
          childToolNames = Object.keys(input.tools);
          return { uiMessages: [], steps: [{}], finishReason: "stop" };
        },
      },
    });
    const runner = createSubagentRunner({
      parentPorts,
      base: {
        orgId: "org-1",
        employeeId: "emp-1",
        conversationId: "conv-1",
        modelId: "anthropic/claude-haiku-4-5-20251001",
      },
    });
    await runner({
      parentAgentRunId: "run-1",
      instructions: "go",
      allowedToolNames: ["read"],
      inheritedRefIds: [],
    } as never);
    expect(childToolNames).toEqual(["read"]);
    expect(childToolNames).not.toContain(SPAWN_SUBAGENT_TOOL_NAME);
    expect(childToolNames).not.toContain("write");
  });

  it("the spawn tool input schema does not expose parentAgentRunId", () => {
    const runner = createSubagentRunner({
      parentPorts: buildPorts({}),
      base: { orgId: "org-1", employeeId: "emp-1", conversationId: "conv-1" },
    });
    const toolSet = createSpawnSubagentTool({
      runner,
      parentAgentRunId: "run-1",
    });
    const spawnTool = toolSet[SPAWN_SUBAGENT_TOOL_NAME] as unknown as {
      inputSchema: { safeParse: (v: unknown) => { success: boolean } };
    };
    // A model attempting to set parentAgentRunId is rejected by the strict
    // schema (no runtime context smuggled into the model-facing tool).
    const parsed = spawnTool.inputSchema.safeParse({
      instructions: "go",
      allowedToolNames: [],
      parentAgentRunId: "attacker-supplied",
    });
    expect(parsed.success).toBe(false);
  });

  it("the loop registers spawn_subagent only when enableSubagents is set", async () => {
    let toolNamesWith: readonly string[] = [];
    let toolNamesWithout: readonly string[] = [];
    const portsWith = buildPorts({
      toolRegistry: fakeToolRegistry(["read"]),
      streamWriter: {
        runAgentStream: async (input) => {
          toolNamesWith = Object.keys(input.tools);
          return { uiMessages: [], steps: [{}], finishReason: "stop" };
        },
      },
    });
    await runAgentTurn(baseInput(), portsWith, { enableSubagents: true });
    expect(toolNamesWith).toContain(SPAWN_SUBAGENT_TOOL_NAME);

    const portsWithout = buildPorts({
      toolRegistry: fakeToolRegistry(["read"]),
      streamWriter: {
        runAgentStream: async (input) => {
          toolNamesWithout = Object.keys(input.tools);
          return { uiMessages: [], steps: [{}], finishReason: "stop" };
        },
      },
    });
    await runAgentTurn(baseInput(), portsWithout);
    expect(toolNamesWithout).not.toContain(SPAWN_SUBAGENT_TOOL_NAME);
  });
});
