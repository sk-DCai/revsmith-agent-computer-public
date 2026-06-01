// Tests: tool descriptor + registry + executeTool happy/sad paths.

import { err, ok } from "neverthrow";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createInMemorySeqAllocator } from "../events/event-seq.js";
import { createInMemoryEventLedger } from "../events/local-event-ledger.js";
import { createCancellationToken } from "../runtime/cancellation.js";
import {
  AgentRunIdSchema,
  AgentThreadIdSchema,
} from "../runtime/run-config.js";
import { createNoopVfsBackend } from "../vfs/composite-backend.js";
import { createInMemoryResultRefStore } from "../vfs/result-ref-types.js";
import { executeTool } from "./execute.js";
import {
  createInMemoryToolRegistry,
  type ToolAdapter,
} from "./registry.js";
import {
  attachToolResultSummarizer,
  buildToolDescriptor,
  getToolResultSummarizer,
  type ToolDescriptor,
  ToolDescriptorSchema,
} from "./tool-contract.js";
import type { ToolExecutionContext } from "./tool-execution-context.js";

const RUN_ID = AgentRunIdSchema.parse("run_tools_1");
const THREAD_ID = AgentThreadIdSchema.parse("thread_tools_1");

function buildCtx(): ToolExecutionContext {
  return {
    agentRunId: RUN_ID,
    agentThreadId: THREAD_ID,
    seq: 0,
    toolCallId: "tc_1",
    cancellation: createCancellationToken(),
    ledger: createInMemoryEventLedger(),
    allocator: createInMemorySeqAllocator(),
    vfs: createNoopVfsBackend(),
    resultRefStore: createInMemoryResultRefStore(),
    actor: { id: "user_1" },
    source: "harness",
  };
}

function makeEchoDescriptor(): ToolDescriptor<{ value: string }, { echoed: string }> {
  const built = buildToolDescriptor<{ value: string }, { echoed: string }>({
    name: "echo_tool",
    description: "echoes the input",
    approvalRef: "approval:default",
    runtimeLocation: "workflow_step",
    toolClass: "local_compute",
    accessMode: "read",
    display: {
      title: "Echo",
      category: "test",
      cardKind: "generic",
    },
    resultPolicy: {
      inlinePreferred: true,
      redactionRules: [],
    },
    inputSchema: z.object({ value: z.string() }),
    outputSchema: z.object({ echoed: z.string() }),
  });
  if (built.isErr()) throw new Error("descriptor build failed");
  return built.value;
}

describe("buildToolDescriptor", () => {
  it("accepts a valid snake_case descriptor", () => {
    const built = makeEchoDescriptor();
    expect(built.metadata.name).toBe("echo_tool");
    expect(built.metadata.display.title).toBe("Echo");
  });

  it("rejects non-snake_case name", () => {
    const built = buildToolDescriptor({
      name: "EchoTool",
      description: "x",
      approvalRef: "approval:default",
      runtimeLocation: "workflow_step",
      toolClass: "local_compute",
      accessMode: "read",
      display: { title: "x", category: "x", cardKind: "x" },
      resultPolicy: { inlinePreferred: true, redactionRules: [] },
      inputSchema: z.unknown(),
      outputSchema: z.unknown(),
    });
    expect(built.isErr()).toBe(true);
  });

  it("rejects too-long description", () => {
    const built = buildToolDescriptor({
      name: "ok_tool",
      description: "x".repeat(2001),
      approvalRef: "approval:default",
      runtimeLocation: "workflow_step",
      toolClass: "local_compute",
      accessMode: "read",
      display: { title: "x", category: "x", cardKind: "x" },
      resultPolicy: { inlinePreferred: true, redactionRules: [] },
      inputSchema: z.unknown(),
      outputSchema: z.unknown(),
    });
    expect(built.isErr()).toBe(true);
  });

  it("keeps summarizeResult as TS-only descriptor data", () => {
    const built = buildToolDescriptor<{ path: string }, { path: string }>({
      name: "summary_tool",
      description: "summarizes output",
      approvalRef: "approval:default",
      runtimeLocation: "workflow_step",
      toolClass: "local_compute",
      accessMode: "read",
      display: { title: "Summary", category: "test", cardKind: "generic" },
      resultPolicy: { inlinePreferred: true, redactionRules: [] },
      inputSchema: z.object({ path: z.string() }),
      outputSchema: z.object({ path: z.string() }),
      summarizeResult: (input, output) => ({
        title: `Read ${output.path}`,
        text: `Read ${output.path}`,
        paths: [input.path, output.path],
      }),
    });
    expect(built.isOk()).toBe(true);
    if (built.isErr()) return;
    expect(built.value.summarizeResult).toBeDefined();
    expect("summarizeResult" in built.value.metadata).toBe(false);
    expect(ToolDescriptorSchema.safeParse(built.value.metadata).success).toBe(true);
  });

  it("attaches and reads a non-enumerable tool result summarizer", () => {
    const tool = { execute: async () => ({ ok: true }) };
    const summarizer = () => ({ title: "done", text: "done" });
    attachToolResultSummarizer(tool, summarizer);
    expect(getToolResultSummarizer(tool)).toBe(summarizer);
    expect(Object.keys(tool)).toEqual(["execute"]);
  });
});

describe("createInMemoryToolRegistry", () => {
  it("registers, looks up, and lists by runtime location", () => {
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => ok({ echoed: input.value });
    const registered = reg.register({ descriptor, adapter });
    expect(registered.isOk()).toBe(true);

    const found = reg.lookup("echo_tool");
    expect(found).toBeDefined();
    expect(found?.descriptor.metadata.name).toBe("echo_tool");

    const list = reg.list();
    expect(list.length).toBe(1);

    const filtered = reg.list({ runtimeLocation: "cloud_worker" });
    expect(filtered.length).toBe(0);
  });

  it("rejects duplicate names", () => {
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => ok({ echoed: input.value });
    expect(reg.register({ descriptor, adapter }).isOk()).toBe(true);
    expect(reg.register({ descriptor, adapter }).isErr()).toBe(true);
  });
});

describe("executeTool", () => {
  it("happy path: emits started, output, completed events and returns ok envelope", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => ok({ echoed: input.value });
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: { toolCallId: "tc_1", toolName: "echo_tool", input: { value: "hi" } },
      registry: reg,
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.outcome).toBe("ok");
      if (out.value.outcome === "ok") {
        expect(out.value.toolName).toBe("echo_tool");
      }
    }

    const events: string[] = [];
    for await (const ev of ctx.ledger.read({ agentRunId: RUN_ID })) {
      events.push(ev.type);
    }
    expect(events).toEqual(["tool.started", "tool.output", "tool.completed"]);
  });

  it("rejects invalid call envelope without invoking adapter", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    let invoked = 0;
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => {
      invoked += 1;
      return ok({ echoed: input.value });
    };
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: { toolCallId: "", toolName: "echo_tool", input: {} },
      registry: reg,
      ctx,
    });
    expect(out.isErr()).toBe(true);
    if (out.isErr()) expect(out.error.kind).toBe("validation_error");
    expect(invoked).toBe(0);
  });

  it("rejects invalid input via descriptor schema without invoking adapter", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    let invoked = 0;
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => {
      invoked += 1;
      return ok({ echoed: input.value });
    };
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: {
        toolCallId: "tc_1",
        toolName: "echo_tool",
        input: { value: 123 }, // wrong type
      },
      registry: reg,
      ctx,
    });
    expect(out.isErr()).toBe(true);
    if (out.isErr()) expect(out.error.kind).toBe("validation_error");
    expect(invoked).toBe(0);
  });

  it("returns err(cancelled) when the context is already cancelled", async () => {
    const ctx = buildCtx();
    ctx.cancellation.cancel("user_aborted");
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => ok({ echoed: input.value });
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: { toolCallId: "tc_1", toolName: "echo_tool", input: { value: "x" } },
      registry: reg,
      ctx,
    });
    expect(out.isErr()).toBe(true);
    if (out.isErr()) expect(out.error.kind).toBe("cancelled");
  });

  it("returns ok envelope outcome:error on adapter typed failure with tool.failed event", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async () =>
      err({
        kind: "tool_error",
        code: "external",
        toolName: "echo_tool",
        message: "upstream down",
      });
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: { toolCallId: "tc_1", toolName: "echo_tool", input: { value: "hi" } },
      registry: reg,
      ctx,
    });
    expect(out.isOk()).toBe(true);
    if (out.isOk()) {
      expect(out.value.outcome).toBe("error");
      if (out.value.outcome === "error") {
        expect(out.value.error.code).toBe("external");
      }
    }
    const events: string[] = [];
    for await (const ev of ctx.ledger.read({ agentRunId: RUN_ID })) {
      events.push(ev.type);
    }
    expect(events).toEqual(["tool.started", "tool.failed"]);
  });

  it("converts adapter throw to programmer_error and emits tool.failed", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async () => {
      throw new Error("kaboom");
    };
    reg.register({ descriptor, adapter });

    const out = await executeTool({
      call: { toolCallId: "tc_1", toolName: "echo_tool", input: { value: "hi" } },
      registry: reg,
      ctx,
    });
    expect(out.isErr()).toBe(true);
    if (out.isErr()) {
      expect(out.error.kind).toBe("programmer_error");
    }
    const events: string[] = [];
    for await (const ev of ctx.ledger.read({ agentRunId: RUN_ID })) {
      events.push(ev.type);
    }
    expect(events).toEqual(["tool.started", "tool.failed"]);
  });

  it("returns tool_error not_found for unregistered tools", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const out = await executeTool({
      call: { toolCallId: "tc_1", toolName: "missing_tool", input: {} },
      registry: reg,
      ctx,
    });
    expect(out.isErr()).toBe(true);
    if (out.isErr() && out.error.kind === "tool_error") {
      expect(out.error.code).toBe("not_found");
    }
  });

  it("emits monotonic sequence numbers on the happy path", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const descriptor = makeEchoDescriptor();
    const adapter: ToolAdapter<{ value: string }, { echoed: string }> = async (
      input,
    ) => ok({ echoed: input.value });
    reg.register({ descriptor, adapter });

    await executeTool({
      call: { toolCallId: "tc_1", toolName: "echo_tool", input: { value: "x" } },
      registry: reg,
      ctx,
    });
    const seqs: number[] = [];
    for await (const ev of ctx.ledger.read({ agentRunId: RUN_ID })) {
      seqs.push(ev.seq);
    }
    expect(seqs).toHaveLength(3);
    const [s0, s1, s2] = seqs;
    if (s0 === undefined || s1 === undefined || s2 === undefined) {
      throw new Error("expected three ledger events");
    }
    expect(s0).toBeLessThan(s1);
    expect(s1).toBeLessThan(s2);
  });

  it("emits result-ref.created before completing offloaded output", async () => {
    const ctx = buildCtx();
    const reg = createInMemoryToolRegistry();
    const built = buildToolDescriptor<{ value: string }, string>({
      name: "large_output_tool",
      description: "returns a large output",
      approvalRef: "approval:default",
      runtimeLocation: "workflow_step",
      toolClass: "local_compute",
      accessMode: "read",
      display: { title: "Large", category: "test", cardKind: "generic" },
      resultPolicy: { inlinePreferred: true, redactionRules: [] },
      inputSchema: z.object({ value: z.string() }),
      outputSchema: z.string(),
    });
    if (built.isErr()) throw new Error("descriptor build failed");
    const adapter: ToolAdapter<{ value: string }, string> = async () =>
      ok("x".repeat(10_000));
    reg.register({ descriptor: built.value, adapter });

    const out = await executeTool({
      call: {
        toolCallId: "tc_1",
        toolName: "large_output_tool",
        input: { value: "x" },
      },
      registry: reg,
      ctx,
    });
    expect(out.isOk()).toBe(true);

    const events: string[] = [];
    for await (const ev of ctx.ledger.read({ agentRunId: RUN_ID })) {
      events.push(ev.type);
    }
    expect(events).toEqual([
      "tool.started",
      "result-ref.created",
      "tool.output",
      "tool.completed",
    ]);
  });
});
