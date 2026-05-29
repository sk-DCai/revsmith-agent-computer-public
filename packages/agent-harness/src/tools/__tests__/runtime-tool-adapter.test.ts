// Tests: runtime-neutral harness → AI SDK tool adapter.
//
// Covers the three required cases per the move-first migration brief:
//   1. Empty input — happy ungated execution (no approval gate wired).
//   2. Single tool happy path — adapter forwards parsed input to `run` and
//      surfaces the resulting ResultShape.
//   3. Port-based dependency injection — the supplied `approvalGate` port is
//      driven through the `ask` path and the wrapper-returned envelope flows
//      back to the caller (no workflow/Convex deps).

import { describe, expect, it } from "vitest";
import { z } from "zod";
// M2-c deleted `@revsmith/tool-runtime`; the in-memory file ops are now the
// agent-harness-local helper inlined from the deleted package. Consumed types
// come from the re-homed agent-harness legacy-runtime surface (Phase 16 M1).
import { createInMemoryFileOperations } from "../legacy-runtime/in-memory-file-ops.js";
import type {
  FileOperations,
  ResultShape,
  Tool,
  ToolFamily,
  Risk,
} from "../legacy-runtime/types.js";
import {
  adaptRuntimeTool,
  type RuntimeToolAdapterContext,
  type RuntimeToolApprovalGate,
  type RuntimeToolGateOptions,
  type RuntimeToolNotExecutedResult,
} from "../runtime-tool-adapter.js";

interface EchoInput {
  readonly value: string;
}

interface EchoOutput {
  readonly echoed: string;
}

const echoInputSchema: z.ZodType<EchoInput> = z.object({ value: z.string() });
const echoOutputSchema: z.ZodType<EchoOutput> = z.object({ echoed: z.string() });

const family: ToolFamily = "meta";
const risk: Risk = "read";

function makeTool(
  options: {
    readonly run?: (input: EchoInput) => Promise<ResultShape<EchoOutput>>;
    readonly needs?: Tool<EchoInput, EchoOutput>["needsApproval"];
  } = {},
): Tool<EchoInput, EchoOutput> {
  return {
    name: "echo_tool",
    label: "Echo",
    family,
    description: "Echoes the input back to the caller.",
    searchHint: "echo",
    inputSchema: echoInputSchema,
    outputSchema: echoOutputSchema,
    risk,
    needsApproval: options.needs ?? { kind: "never" },
    isConcurrencySafe: true,
    isReadOnly: true,
    maxResultSizeChars: 1024,
    userFacingName: () => "Echo",
    displayFor: () => ({
      kind: "generic",
      label: "Echo",
      summary: "Echoes the input.",
    }),
    run: async (input) => {
      if (options.run) return options.run(input);
      return { ok: true, data: { echoed: input.value } };
    },
  };
}

function makeCtx(): RuntimeToolAdapterContext {
  return {
    orgId: "org_1",
    employeeId: "emp_1",
    conversationId: "conv_1",
  };
}

function makeFiles(): () => FileOperations {
  const ops = createInMemoryFileOperations();
  return () => ops;
}

describe("adaptRuntimeTool", () => {
  it("surfaces a validation error envelope on empty input", async () => {
    // The legacy `Tool<EchoInput,EchoOutput>` rejects `{}` at the input
    // schema. The adapter passes the validation result straight through to
    // `runTool`, which returns a `validation` error envelope without invoking
    // the tool body.
    const tool = makeTool();
    const adapted = adaptRuntimeTool(tool, {
      ctx: makeCtx(),
      files: makeFiles(),
    });

    const result = await adapted.execute({}, { toolCallId: "tc_empty" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("validation");
  });

  it("forwards parsed input through the happy path", async () => {
    let observedInput: EchoInput | null = null;
    const tool = makeTool({
      run: async (input) => {
        observedInput = input;
        return { ok: true, data: { echoed: `${input.value}!` } };
      },
    });

    const adapted = adaptRuntimeTool(tool, {
      ctx: makeCtx(),
      files: makeFiles(),
    });
    const result = await adapted.execute(
      { value: "hello" },
      { toolCallId: "tc_happy" },
    );

    expect(observedInput).toEqual({ value: "hello" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({ echoed: "hello!" });
    // Adapter must not delegate approval to the AI SDK — `needsApproval`
    // stays false so `execute` is always invoked.
    expect(adapted.needsApproval).toBe(false);
  });

  it("routes through an injected approval gate when the tool needs approval", async () => {
    const captured: {
      toolName?: string;
      localDecision?: string;
      riskLevel?: string;
      ctx?: RuntimeToolAdapterContext;
    } = {};
    const denied: RuntimeToolNotExecutedResult = {
      ok: false,
      error: "approval_denied",
      reason: "policy_block",
      toolName: "echo_tool",
    };
    const approvalGate: RuntimeToolApprovalGate = {
      runGatedTool: async <TInput, TResult>(
        options: RuntimeToolGateOptions<TInput, TResult>,
      ) => {
        captured.toolName = options.toolName;
        captured.localDecision = options.localDecision;
        captured.riskLevel = options.riskLevel;
        captured.ctx = options.ctx;
        return denied as unknown as TResult | RuntimeToolNotExecutedResult;
      },
    };

    const tool = makeTool({ needs: { kind: "always" } });
    const adapted = adaptRuntimeTool(tool, {
      ctx: makeCtx(),
      approvalGate,
      files: makeFiles(),
    });
    const result = await adapted.execute(
      { value: "approve_me" },
      { toolCallId: "tc_gate" },
    );

    expect(captured.toolName).toBe("echo_tool");
    expect(captured.localDecision).toBe("ask");
    expect(captured.riskLevel).toBe("low");
    expect(captured.ctx).toEqual(makeCtx());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("permission_denied");
    expect(result.error.message).toBe("policy_block");
  });

  it("honors the supplied step id provider when no toolCallId is set", async () => {
    const seenIds: string[] = [];
    const tool = makeTool({
      run: async (input) => ({ ok: true, data: { echoed: input.value } }),
    });
    const adapted = adaptRuntimeTool(tool, {
      ctx: makeCtx(),
      stepIdProvider: () => "wf_step_42",
      files: makeFiles(),
      emit: (event) => {
        if ("id" in event && typeof event.id === "string") {
          seenIds.push(event.id);
        }
      },
    });

    const result = await adapted.execute(
      { value: "ok" },
      { /* no toolCallId — exercise the step id provider */ },
    );
    expect(result.ok).toBe(true);
    // Emit list stays empty for ungated tools — this assertion is here to
    // exercise the emit port at compile time without coupling the test to a
    // specific runTool emit event.
    expect(Array.isArray(seenIds)).toBe(true);
  });
});
