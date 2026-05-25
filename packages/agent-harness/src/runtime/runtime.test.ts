import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createCancellationToken } from "./cancellation.js";
import { createDurableAgentSession } from "./durable-agent-session.js";
import { HarnessErrorSchema, toHarnessError } from "./errors.js";
import {
  AgentRunConfigSchema,
  AgentRunIdSchema,
  AgentThreadIdSchema,
} from "./run-config.js";
import { createWorkflowEntrypoint } from "./workflow-entrypoint.js";

const streamMock = vi.fn(async (_args: unknown) => ({
  messages: [],
  steps: [],
  toolCalls: [],
  toolResults: [],
  experimental_output: undefined as never,
}));

const constructorMock = vi.fn();

vi.mock("@workflow/ai/agent", () => {
  class DurableAgent {
    constructor(options: unknown) {
      constructorMock(options);
    }
    stream(args: unknown): unknown {
      return streamMock(args);
    }
    generate(): void {}
  }
  return { DurableAgent };
});

describe("HarnessErrorSchema", () => {
  it("parses every variant", () => {
    const variants = [
      { kind: "vendor_error", vendor: "workflow", message: "boom" },
      { kind: "validation_error", path: ["a", 1], message: "bad" },
      { kind: "cancelled", reason: "user_aborted" },
      {
        kind: "interrupt_required",
        hookKind: "approval",
        hookToken: "tok_1",
      },
      {
        kind: "tool_error",
        toolName: "read_file",
        code: "not_found",
        message: "missing",
      },
      { kind: "programmer_error", message: "oops" },
    ];
    for (const v of variants) {
      expect(HarnessErrorSchema.safeParse(v).success).toBe(true);
    }
  });

  it("rejects unknown kinds", () => {
    expect(
      HarnessErrorSchema.safeParse({ kind: "unknown", message: "x" }).success,
    ).toBe(false);
  });
});

describe("toHarnessError", () => {
  it("returns the same value when it already matches the schema", () => {
    const e = {
      kind: "tool_error" as const,
      toolName: "x",
      code: "internal",
      message: "y",
    };
    expect(toHarnessError(e)).toEqual(e);
  });

  it("wraps Error instances as programmer_error", () => {
    const e = new Error("kaboom");
    const r = toHarnessError(e);
    expect(r.kind).toBe("programmer_error");
    if (r.kind === "programmer_error") {
      expect(r.message).toBe("kaboom");
      expect(typeof r.stack === "string" || r.stack === undefined).toBe(true);
    }
  });

  it("wraps unknown values as programmer_error with stringified message", () => {
    const r = toHarnessError("oops");
    expect(r).toEqual({ kind: "programmer_error", message: "oops" });
  });
});

describe("AgentRunConfigSchema", () => {
  it("accepts a valid config", () => {
    const parsed = AgentRunConfigSchema.safeParse({
      agentRunId: "run_1",
      agentThreadId: "thread_1",
      actor: { kind: "user", id: "user_1" },
      model: { provider: "anthropic", modelId: "claude-opus" },
      runtimeLocation: "workflow_step",
      createdAt: "2026-05-25T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects missing fields", () => {
    const parsed = AgentRunConfigSchema.safeParse({
      agentRunId: "run_1",
    });
    expect(parsed.success).toBe(false);
  });

  it("brand types are usable at the type level", () => {
    const id = AgentRunIdSchema.parse("run_2");
    const tid = AgentThreadIdSchema.parse("thread_2");
    expect(typeof id).toBe("string");
    expect(typeof tid).toBe("string");
  });
});

describe("createCancellationToken", () => {
  it("starts not cancelled", () => {
    const t = createCancellationToken();
    expect(t.isCancelled()).toBe(false);
    expect(t.reason()).toBeUndefined();
    expect(t.signal.aborted).toBe(false);
  });

  it("cancel flips state, fires onCancel handlers, aborts signal", () => {
    const t = createCancellationToken();
    const handler = vi.fn();
    t.onCancel(handler);
    t.cancel("user_aborted");
    expect(t.isCancelled()).toBe(true);
    expect(t.reason()).toBe("user_aborted");
    expect(t.signal.aborted).toBe(true);
    expect(handler).toHaveBeenCalledWith("user_aborted");
  });

  it("ignores a second cancel call", () => {
    const t = createCancellationToken();
    const handler = vi.fn();
    t.onCancel(handler);
    t.cancel("timeout");
    t.cancel("shutdown");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(t.reason()).toBe("timeout");
  });

  it("onCancel returns an unsubscribe function", () => {
    const t = createCancellationToken();
    const handler = vi.fn();
    const off = t.onCancel(handler);
    off();
    t.cancel("external");
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("createDurableAgentSession", () => {
  it("forwards stream() args 1:1 to the underlying agent", async () => {
    streamMock.mockClear();
    constructorMock.mockClear();
    const sessionResult = createDurableAgentSession({
      agentRunId: AgentRunIdSchema.parse("run_a"),
      agentOptions: {
        model: "anthropic/claude-opus",
      } as never,
    });
    expect(sessionResult.isOk()).toBe(true);
    if (sessionResult.isErr()) return;
    const session = sessionResult.value;
    expect(constructorMock).toHaveBeenCalledOnce();
    const writable = new WritableStream<never>();
    const args = {
      messages: [{ role: "user", content: "hi" }],
      writable,
      activeTools: ["x"],
    };
    await session.stream(args as never);
    expect(streamMock).toHaveBeenCalledOnce();
    expect(streamMock.mock.calls[0]?.[0]).toBe(args);
  });
});

describe("createWorkflowEntrypoint", () => {
  const InputSchema = z.object({ x: z.number() });
  const OutputSchema = z.object({ y: z.number() });

  it("invokes happy path through runFn", async () => {
    const ep = createWorkflowEntrypoint({
      name: "demo",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      agentRunId: AgentRunIdSchema.parse("run_b"),
      runFn: async (input) => ok({ y: input.x + 1 }),
    });
    const result = await ep.invoke({ x: 1 });
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value).toEqual({ y: 2 });
    }
  });

  it("returns validation_error on bad input", async () => {
    const ep = createWorkflowEntrypoint({
      name: "demo",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      agentRunId: AgentRunIdSchema.parse("run_c"),
      runFn: async () => ok({ y: 0 }),
    });
    const result = await ep.invoke({ x: "nope" });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("converts thrown errors to programmer_error", async () => {
    const ep = createWorkflowEntrypoint({
      name: "demo",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      agentRunId: AgentRunIdSchema.parse("run_d"),
      runFn: async () => {
        throw new Error("explode");
      },
    });
    const result = await ep.invoke({ x: 1 });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("programmer_error");
    }
  });

  it("returns validation_error when output schema rejects runFn result", async () => {
    const ep = createWorkflowEntrypoint({
      name: "demo",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      agentRunId: AgentRunIdSchema.parse("run_e"),
      runFn: async () => ok({ y: "not a number" } as unknown as { y: number }),
    });
    const result = await ep.invoke({ x: 1 });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("validation_error");
    }
  });

  it("propagates runFn errors as-is", async () => {
    const ep = createWorkflowEntrypoint({
      name: "demo",
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      agentRunId: AgentRunIdSchema.parse("run_f"),
      runFn: async () =>
        err({
          kind: "tool_error",
          toolName: "t",
          code: "internal",
          message: "boom",
        }),
    });
    const result = await ep.invoke({ x: 1 });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.kind).toBe("tool_error");
    }
  });
});
