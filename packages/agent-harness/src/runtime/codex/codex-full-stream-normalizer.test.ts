import type { ProviderMetadata, TextStreamPart, ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import {
  type StepLedgerPart,
  StepLedgerPartSchema,
} from "../../stream/step-ledger-part.js";
import {
  CODEX_APP_SERVER_BASELINE,
  CODEX_APP_SERVER_PROVIDER_KEY,
  type CodexAppServerSeam,
  buildCodexAppServerSettings,
} from "./codex-app-server-config.js";
import {
  extractCodexFinishCorrelation,
  extractCodexItemId,
} from "./codex-correlation.js";
import { createCodexFullStreamNormalizer } from "./codex-full-stream-normalizer.js";

// ---------------------------------------------------------------------------
// HAND-BUILT Codex `fullStream` part fixtures (NO real CLI in CI). The
// normalizer is a pure mapper, so we feed `TextStreamPart` values directly,
// shaped to match the live-probe `codexAppServer` v1.2.1 findings in
// docs/architecture/agent-durability-inngest-plan-Claude.md. The cast narrows
// our minimal literals onto the (large) `TextStreamPart` union without
// restating every optional field.
// ---------------------------------------------------------------------------

function part(p: unknown): TextStreamPart<ToolSet> {
  return p as TextStreamPart<ToolSet>;
}

// Probe-shaped Codex `commandExecution` tool-call input envelope.
function codexExecInput(id: string, command: string): Record<string, unknown> {
  return {
    type: "commandExecution",
    id,
    command,
    cwd: "/workspace",
    processId: 4242,
    source: "agent",
    status: "inProgress",
    commandActions: [],
    aggregatedOutput: null,
    exitCode: null,
    durationMs: null,
  };
}

// Probe-shaped Codex completed `commandExecution` result envelope.
function codexExecResult(
  id: string,
  command: string,
  output: string,
): Record<string, unknown> {
  return {
    type: "commandExecution",
    id,
    command,
    cwd: "/workspace",
    status: "completed",
    aggregatedOutput: output,
    exitCode: 0,
    durationMs: 12,
  };
}

// Probe finish providerMetadata: { threadId, turnId, toolExecutionStats }.
const CODEX_FINISH_META: ProviderMetadata = {
  [CODEX_APP_SERVER_PROVIDER_KEY]: {
    threadId: "th_codex_1",
    turnId: "tn_codex_1",
    toolExecutionStats: {
      totalCalls: 3,
      totalDurationMs: 36,
      byType: { exec: 3, patch: 0, mcp: 0, web_search: 0, other: 0 },
    },
  },
};

const USAGE = {
  inputTokens: 200,
  outputTokens: 80,
  totalTokens: 280,
};

function drain(
  parts: readonly TextStreamPart<ToolSet>[],
  initialStepSeq?: number,
): StepLedgerPart[] {
  const normalizer = createCodexFullStreamNormalizer({
    ...(initialStepSeq !== undefined ? { initialStepSeq } : {}),
  });
  const out: StepLedgerPart[] = [];
  for (const p of parts) {
    out.push(...normalizer.accept(p));
  }
  return out;
}

describe("createCodexFullStreamNormalizer", () => {
  it("sequences MULTIPLE Codex provider-executed tool calls within ONE AI SDK step", () => {
    // Live-probe ground truth: a prompt asking for three shell commands lands
    // ALL of them in steps[0]. Here we use two exec calls plus their results,
    // all inside ONE step, each carrying providerExecuted/dynamic. The ledger
    // MUST sequence them on the SAME stepSeq with monotonic partSeq.
    const parts = [
      part({ type: "start" }),
      part({ type: "start-step", request: {}, warnings: [] }),
      // tool 1: input streaming markers (live-overlay only) then the resolved call.
      part({ type: "tool-input-start", id: "call_a", toolName: "exec" }),
      part({ type: "tool-input-delta", id: "call_a", delta: "{\"command\"" }),
      part({ type: "tool-input-end", id: "call_a" }),
      part({
        type: "tool-call",
        toolCallId: "call_a",
        toolName: "exec",
        input: codexExecInput("call_a", "ls -la"),
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "tool-result",
        toolCallId: "call_a",
        toolName: "exec",
        input: codexExecInput("call_a", "ls -la"),
        output: codexExecResult("call_a", "ls -la", "file1\nfile2"),
        dynamic: true,
      }),
      // tool 2 in the SAME step.
      part({
        type: "tool-call",
        toolCallId: "call_b",
        toolName: "exec",
        input: codexExecInput("call_b", "pwd"),
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "tool-result",
        toolCallId: "call_b",
        toolName: "exec",
        input: codexExecInput("call_b", "pwd"),
        output: codexExecResult("call_b", "pwd", "/workspace"),
        dynamic: true,
      }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "tool-calls",
        rawFinishReason: "completed",
        providerMetadata: CODEX_FINISH_META,
      }),
      part({ type: "finish", finishReason: "tool-calls", totalUsage: USAGE }),
    ];

    const result = drain(parts);

    // All emitted parts land on step 0, partSeq strictly increasing.
    // 2 intents + (output, completed) x2 + step_finished = 7 parts.
    expect(result.every((p) => p.stepSeq === 0)).toBe(true);
    expect(result.map((p) => p.partSeq)).toEqual([0, 1, 2, 3, 4, 5, 6]);

    // Ordered kinds: intent a, (output a, completed a), intent b,
    // (output b, completed b), step_finished — preserving Codex arrival order
    // (call_a's result precedes call_b's call in this fixture).
    expect(result.map((p) => p.kind)).toEqual([
      "tool_intent",
      "tool_output",
      "tool_completed",
      "tool_intent",
      "tool_output",
      "tool_completed",
      "step_finished",
    ]);

    // Codex correlation: the AI SDK toolCallId IS the Codex itemId (call_...).
    const intents = result.filter((p) => p.kind === "tool_intent");
    expect(intents.map((p) => (p as { toolCallId: string }).toolCallId)).toEqual([
      "call_a",
      "call_b",
    ]);
    // Every Codex tool part carries providerExecuted + dynamic.
    expect(
      intents.every(
        (p) =>
          (p as { providerExecuted: boolean }).providerExecuted === true &&
          (p as { dynamic: boolean }).dynamic === true,
      ),
    ).toBe(true);

    // Tool outputs correlate to the right calls, in order.
    const outputs = result.filter((p) => p.kind === "tool_output");
    expect(outputs.map((p) => (p as { toolCallId: string }).toolCallId)).toEqual([
      "call_a",
      "call_b",
    ]);
    // commandExecution result envelopes are struct previews (not bare strings).
    expect(
      outputs.every((p) => (p as { previewKind: string }).previewKind === "struct"),
    ).toBe(true);

    // Every emitted part validates against the canonical (Convex-mirrored) schema.
    for (const p of result) {
      expect(StepLedgerPartSchema.safeParse(p).success).toBe(true);
    }
  });

  it("emits step_finished carrying finishReason + usage + Codex providerMetadata (threadId/turnId/toolExecutionStats)", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-delta", id: "m1", text: "done" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "completed",
        providerMetadata: CODEX_FINISH_META,
      }),
    ];

    const result = drain(parts);
    const finished = result.find((p) => p.kind === "step_finished") as Extract<
      StepLedgerPart,
      { kind: "step_finished" }
    >;
    expect(finished).toBeDefined();
    expect(finished.finishReason).toBe("stop");
    expect(finished.usage).toEqual({
      inputTokens: 200,
      outputTokens: 80,
      totalTokens: 280,
    });

    // Raw Codex provider block preserved verbatim for opaque replay.
    const meta = finished.providerMetadata as Record<string, unknown>;
    expect(meta[CODEX_APP_SERVER_PROVIDER_KEY]).toEqual(
      CODEX_FINISH_META[CODEX_APP_SERVER_PROVIDER_KEY],
    );

    // Normalized correlation mirror hoisted for downstream persistence — these
    // are provider-CORRELATION ids, never RevSmith primary identity.
    const correlation = meta.codexCorrelation as {
      threadId: string;
      turnId: string;
      toolExecutionStats: { totalCalls: number; byType: Record<string, number> };
    };
    expect(correlation.threadId).toBe("th_codex_1");
    expect(correlation.turnId).toBe("tn_codex_1");
    expect(correlation.toolExecutionStats.totalCalls).toBe(3);
    expect(correlation.toolExecutionStats.byType.exec).toBe(3);

    expect(StepLedgerPartSchema.safeParse(finished).success).toBe(true);
  });

  it("maps text and reasoning deltas to overlay parts and drops pure markers", () => {
    const parts = [
      part({ type: "start" }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "reasoning-start", id: "r1" }),
      part({ type: "reasoning-delta", id: "r1", text: "thinking..." }),
      part({ type: "reasoning-end", id: "r1" }),
      part({ type: "text-start", id: "m1" }),
      part({ type: "text-delta", id: "m1", text: "Hello " }),
      part({ type: "text-delta", id: "m1", text: "world" }),
      part({ type: "text-end", id: "m1" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "completed",
        providerMetadata: undefined,
      }),
    ];

    const result = drain(parts);

    // start/text-start/text-end/reasoning-start/reasoning-end produce NO part.
    expect(result.map((p) => p.kind)).toEqual([
      "reasoning_delta",
      "model_delta",
      "model_delta",
      "step_finished",
    ]);

    const deltas = result.filter((p) => p.kind === "model_delta");
    expect(deltas.map((p) => (p as { preview: string }).preview)).toEqual([
      "Hello ",
      "world",
    ]);
    expect(
      deltas.every((p) => (p as { messageId: string }).messageId === "m1"),
    ).toBe(true);

    const reasoning = result.find((p) => p.kind === "reasoning_delta") as {
      preview: string;
      messageId: string;
    };
    expect(reasoning.preview).toBe("thinking...");
    expect(reasoning.messageId).toBe("r1");

    // With no Codex provider metadata, step_finished omits providerMetadata.
    const finished = result.find((p) => p.kind === "step_finished") as Extract<
      StepLedgerPart,
      { kind: "step_finished" }
    >;
    expect(finished.providerMetadata).toBeUndefined();
  });

  it("advances stepSeq across steps, resets partSeq, and honors initialStepSeq resume", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-call",
        toolCallId: "call_a",
        toolName: "exec",
        input: codexExecInput("call_a", "ls"),
        providerExecuted: true,
        dynamic: true,
      }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "tool-calls",
        rawFinishReason: "completed",
        providerMetadata: undefined,
      }),
      part({ type: "start-step", request: {}, warnings: [] }),
      part({ type: "text-delta", id: "m2", text: "final" }),
      part({
        type: "finish-step",
        response: {},
        usage: USAGE,
        finishReason: "stop",
        rawFinishReason: "completed",
        providerMetadata: undefined,
      }),
    ];

    // Resuming host passes lastFinishedStepSeq + 1 = 5.
    const result = drain(parts, 5);
    const step5 = result.filter((p) => p.stepSeq === 5);
    const step6 = result.filter((p) => p.stepSeq === 6);
    expect(step5.map((p) => p.kind)).toEqual(["tool_intent", "step_finished"]);
    expect(step6.map((p) => p.kind)).toEqual(["model_delta", "step_finished"]);
    expect(step5.map((p) => p.partSeq)).toEqual([0, 1]);
    expect(step6.map((p) => p.partSeq)).toEqual([0, 1]);
  });

  it("maps a declined approval (tool-output-denied) and a preliminary result correctly", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      // streaming partial output: output-only, no completion.
      part({
        type: "tool-result",
        toolCallId: "call_a",
        toolName: "exec",
        input: codexExecInput("call_a", "tail -f log"),
        output: codexExecResult("call_a", "tail -f log", "partial"),
        preliminary: true,
        dynamic: true,
      }),
      // approval declined -> Codex surfaces tool-output-denied -> tool_failed.
      part({ type: "tool-output-denied", toolCallId: "call_b", toolName: "exec" }),
    ];
    const result = drain(parts);
    expect(result.map((p) => p.kind)).toEqual(["tool_output", "tool_failed"]);
    const failed = result[1] as Extract<StepLedgerPart, { kind: "tool_failed" }>;
    expect(failed.code).toBe("tool_output_denied");
  });

  it("maps a tool-approval-request to approval_requested (Codex approvalId == toolCallId)", () => {
    const parts = [
      part({ type: "start-step", request: {}, warnings: [] }),
      part({
        type: "tool-approval-request",
        approvalId: "call_x",
        toolCall: {
          type: "tool-call",
          toolCallId: "call_x",
          toolName: "exec",
          input: codexExecInput("call_x", "rm -rf build"),
        },
      }),
    ];
    const result = drain(parts);
    const req = result.find((p) => p.kind === "approval_requested") as Extract<
      StepLedgerPart,
      { kind: "approval_requested" }
    >;
    expect(req).toBeDefined();
    expect(req.approvalId).toBe("call_x");
    expect(req.toolCallId).toBe("call_x");
    expect(req.toolName).toBe("exec");
  });
});

// ---------------------------------------------------------------------------
// Config scaffold + C4 approval seam.
// ---------------------------------------------------------------------------

describe("buildCodexAppServerSettings (CodexStreamWriter Spike baseline + C4 seam)", () => {
  it("applies the durability-critical baseline from the plan", () => {
    const settings = buildCodexAppServerSettings();
    expect(settings.threadMode).toBe("persistent");
    expect(settings.persistExtendedHistory).toBe(true);
    expect(settings.approvalPolicy).toBe("on-request");
    expect(settings.sandboxPolicy).toBe("workspace-write");
    expect(settings.autoApprove).toBe(false);
    expect(settings.includeRawChunks).toBe(true);
    expect(settings.requestTimeoutMs).toBe(120_000);
    expect(settings.idleTimeoutMs).toBe(300_000);
  });

  it("leaves serverRequests UNSET when the C4 seam is empty (no accidental undefined key)", () => {
    const settings = buildCodexAppServerSettings();
    expect("serverRequests" in settings).toBe(false);
  });

  it("plugs the C4 approval handler through the serverRequests seam", () => {
    // Simulates C4's injection: an onCommandExecutionApproval handler.
    const handler = async () => ({ decision: "accept" as const });
    const seam: CodexAppServerSeam = {
      serverRequests: { onCommandExecutionApproval: handler },
      cwd: "/workspace",
    };
    const settings = buildCodexAppServerSettings(seam);
    expect(settings.serverRequests?.onCommandExecutionApproval).toBe(handler);
    // C4's seam composes ON TOP of the baseline without disturbing it.
    expect(settings.autoApprove).toBe(false);
    expect(settings.threadMode).toBe("persistent");
    expect(settings.cwd).toBe("/workspace");
  });

  it("does not mutate the frozen baseline", () => {
    const before = { ...CODEX_APP_SERVER_BASELINE };
    buildCodexAppServerSettings({ cwd: "/x", overrides: { effort: "high" } });
    expect({ ...CODEX_APP_SERVER_BASELINE }).toEqual(before);
    expect(Object.isFrozen(CODEX_APP_SERVER_BASELINE)).toBe(true);
  });
});

describe("codex correlation extraction (provider ids are correlation, not primary)", () => {
  it("extracts threadId/turnId/toolExecutionStats from finish providerMetadata", () => {
    const c = extractCodexFinishCorrelation(CODEX_FINISH_META);
    expect(c.threadId).toBe("th_codex_1");
    expect(c.turnId).toBe("tn_codex_1");
    expect(c.toolExecutionStats).toEqual({
      totalCalls: 3,
      totalDurationMs: 36,
      byType: { exec: 3, patch: 0, mcp: 0, web_search: 0, other: 0 },
    });
  });

  it("returns an empty correlation for non-Codex or missing metadata", () => {
    expect(extractCodexFinishCorrelation(undefined)).toEqual({});
    expect(extractCodexFinishCorrelation({ other: { x: 1 } })).toEqual({});
  });

  it("extracts the Codex itemId from a commandExecution envelope", () => {
    expect(extractCodexItemId(codexExecInput("call_z", "echo hi"))).toBe("call_z");
    expect(extractCodexItemId({ itemId: "call_q" })).toBe("call_q");
    expect(extractCodexItemId(null)).toBeUndefined();
    expect(extractCodexItemId("not-an-object")).toBeUndefined();
  });
});
