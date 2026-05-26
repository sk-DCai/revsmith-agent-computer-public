// Phase 08 Chunk 3: low-level `ModelInvokerPort` interface.
//
// Agent-core does NOT import `@ai-sdk/*` (DP-08-b). The concrete invoker that
// imports `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, etc. lives
// outside this package (apps/agent-worker or apps/web during transition).
//
// Phase 14 or apps/agent-worker: implement concrete invoker that imports
// `@ai-sdk/*`.
//
// This port is intentionally typed but not implemented here. Tests substitute
// an in-memory fake (see `default-model-routing-port.test.ts`).

import { z } from "zod";
import { ChosenModelSchema, type ChosenModel } from "./chosen-model.js";

const MessageRoleSchema = z.enum(["user", "assistant", "system"]);

export const ModelInvokeMessageSchema = z
  .object({
    role: MessageRoleSchema,
    content: z.string().max(1_000_000),
  })
  .strict();

export type ModelInvokeMessage = z.infer<typeof ModelInvokeMessageSchema>;

const StopWhenSchema = z
  .object({
    maxSteps: z.number().int().positive().max(64).optional(),
    tokenBudget: z.number().int().positive().max(1_000_000).optional(),
  })
  .strict();

export type ModelInvokeStopWhen = z.infer<typeof StopWhenSchema>;

/**
 * Serialized shape of `ModelInvokeInput` for boundary validation. The TS-side
 * `ModelInvokeInput<TOutput>` narrows `schema` to `z.ZodType<TOutput>` and
 * keeps `abortSignal` typed; the Zod variant uses `z.unknown()` because Zod
 * schemas and AbortSignals are not serializable.
 */
export const ModelInvokeInputSchema = z
  .object({
    model: ChosenModelSchema,
    system: z.string().max(64_000),
    messages: z.array(ModelInvokeMessageSchema).max(1024).readonly(),
    schema: z.unknown().optional(),
    stopWhen: StopWhenSchema.optional(),
    abortSignal: z.unknown().optional(),
  })
  .strict();

export interface ModelInvokeInput<TOutput> {
  readonly model: ChosenModel;
  readonly system: string;
  readonly messages: ReadonlyArray<ModelInvokeMessage>;
  readonly schema?: z.ZodType<TOutput>;
  readonly stopWhen?: ModelInvokeStopWhen;
  readonly abortSignal?: AbortSignal;
}

export const ModelInvokeUsageSchema = z
  .object({
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    durationMs: z.number().int().min(0),
  })
  .strict();

export type ModelInvokeUsage = z.infer<typeof ModelInvokeUsageSchema>;

export const ModelInvokeResultSchema = z
  .object({
    output: z.unknown(),
    usage: ModelInvokeUsageSchema,
  })
  .strict();

export interface ModelInvokeResult<TOutput> {
  readonly output: TOutput;
  readonly usage: ModelInvokeUsage;
}

export interface ModelInvokerPort {
  invoke<TOutput>(
    input: ModelInvokeInput<TOutput>,
  ): Promise<ModelInvokeResult<TOutput>>;
}
