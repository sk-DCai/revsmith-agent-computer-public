// Phase 08: implement ModelRoutingPort backed by AI SDK provider abstraction
// in packages/agent-core/src/model-routing/. Phase 07 only declares the port
// shape so the consolidation function can be unit-tested with a fake.

import type { ZodType } from "zod";

export interface ModelRoutingRequest<TOutput> {
  readonly task: "memory_consolidation";
  readonly schema: ZodType<TOutput>;
  readonly prompt: string;
  readonly maxOutputTokens?: number;
}

export interface ModelRoutingResult<TOutput> {
  readonly object: TOutput;
}

export interface ModelRoutingPort {
  generateObject<TOutput>(
    request: ModelRoutingRequest<TOutput>,
  ): Promise<ModelRoutingResult<TOutput>>;
}
