import { describe, expect, it } from "vitest";
import { z } from "zod";

import type {
  ModelRoutingRequest,
  ModelRoutingResult,
} from "../../memory/consolidate/model-routing-port.js";
import type { ChosenModel } from "../chosen-model.js";
import { createDefaultModelRoutingPort } from "../default-model-routing-port.js";
import type {
  ModelInvokeInput,
  ModelInvokeResult,
  ModelInvokerPort,
} from "../model-invoker-port.js";

interface RecordedCall<TOutput> {
  readonly input: ModelInvokeInput<TOutput>;
}

function makeFakeInvoker(
  responder: (
    input: ModelInvokeInput<unknown>,
  ) => ModelInvokeResult<unknown> = () => ({
    output: { ok: true } as unknown,
    usage: { inputTokens: 10, outputTokens: 20, durationMs: 100 },
  }),
): { invoker: ModelInvokerPort; calls: Array<RecordedCall<unknown>> } {
  const calls: Array<RecordedCall<unknown>> = [];
  const invoker: ModelInvokerPort = {
    async invoke<TOutput>(
      input: ModelInvokeInput<TOutput>,
    ): Promise<ModelInvokeResult<TOutput>> {
      calls.push({ input: input as ModelInvokeInput<unknown> });
      const result = responder(input as ModelInvokeInput<unknown>);
      return result as ModelInvokeResult<TOutput>;
    },
  };
  return { invoker, calls };
}

describe("createDefaultModelRoutingPort", () => {
  it("selects an Anthropic Opus model for memory_consolidation and forwards prompt/schema", async () => {
    const schema = z.object({ ok: z.boolean() });
    const { invoker, calls } = makeFakeInvoker(() => ({
      output: { ok: true },
      usage: { inputTokens: 5, outputTokens: 6, durationMs: 7 },
    }));
    const port = createDefaultModelRoutingPort({ invoker });
    const request: ModelRoutingRequest<{ ok: boolean }> = {
      task: "memory_consolidation",
      schema,
      prompt: "Consolidate these memories.",
      maxOutputTokens: 1024,
    };

    const result = await port.generateObject(request);

    expect(result).toEqual<ModelRoutingResult<{ ok: boolean }>>({
      object: { ok: true },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call).toBeDefined();
    if (!call) {
      throw new Error("unreachable");
    }
    expect(call.input.model.providerId).toBe("anthropic");
    expect(call.input.model.modelId.startsWith("anthropic/claude-opus-")).toBe(
      true,
    );
    expect(call.input.system).toBe("Consolidate these memories.");
    expect(call.input.messages).toEqual([]);
    expect(call.input.schema).toBe(schema);
    expect(call.input.stopWhen).toEqual({ tokenBudget: 1024 });
  });

  it("omits stopWhen when maxOutputTokens is absent", async () => {
    const schema = z.object({ ok: z.boolean() });
    const { invoker, calls } = makeFakeInvoker();
    const port = createDefaultModelRoutingPort({ invoker });
    await port.generateObject({
      task: "memory_consolidation",
      schema,
      prompt: "x",
    });
    const call = calls[0];
    expect(call).toBeDefined();
    if (!call) {
      throw new Error("unreachable");
    }
    expect(call.input.stopWhen).toBeUndefined();
  });

  it("threads through registry overrides for selection", async () => {
    const schema = z.object({ ok: z.boolean() });
    const registry: readonly ChosenModel[] = [
      {
        providerId: "openrouter",
        modelId: "openrouter/custom-consolidator",
        capabilities: { image: true, file: true, audio: false },
        supportsStreaming: true,
        supportsToolCalls: true,
      },
    ];
    const { invoker, calls } = makeFakeInvoker();
    const port = createDefaultModelRoutingPort({ invoker, registry });
    await port.generateObject({
      task: "memory_consolidation",
      schema,
      prompt: "p",
    });
    // The selector with no hint picks the task-kind default, not the registry
    // override. Registry is only consulted when a hint is provided or a media
    // fallback is needed. Asserting the default keeps the behavior obvious
    // and lines up with Phase 07 — runMemoryConsolidation does not set a
    // hint. We assert the default is still anthropic opus.
    const call = calls[0];
    expect(call).toBeDefined();
    if (!call) {
      throw new Error("unreachable");
    }
    expect(call.input.model.providerId).toBe("anthropic");
  });

  it("returns the invoker output verbatim as ModelRoutingResult.object", async () => {
    const schema = z.object({ value: z.string() });
    const { invoker } = makeFakeInvoker(() => ({
      output: { value: "consolidated" },
      usage: { inputTokens: 1, outputTokens: 2, durationMs: 3 },
    }));
    const port = createDefaultModelRoutingPort({ invoker });
    const result = await port.generateObject({
      task: "memory_consolidation",
      schema,
      prompt: "x",
    });
    expect(result.object).toEqual({ value: "consolidated" });
  });

  it("rejects schema-invalid selection inputs (maxOutputTokens out of range)", async () => {
    const schema = z.object({ ok: z.boolean() });
    const { invoker, calls } = makeFakeInvoker();
    const port = createDefaultModelRoutingPort({ invoker });
    await expect(
      port.generateObject({
        task: "memory_consolidation",
        schema,
        prompt: "x",
        maxOutputTokens: -1,
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
