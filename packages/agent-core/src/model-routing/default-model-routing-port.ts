// Phase 08 Chunk 3: DefaultModelRoutingPort.
//
// Adapts the Phase 07 `ModelRoutingPort` interface (used by
// `runMemoryConsolidation`) onto a lower-level `ModelInvokerPort` that the
// host application supplies. The Phase 07 interface is unchanged; this is a
// pure adapter sitting between the consolidation function and a concrete
// AI-SDK-backed invoker that lives outside agent-core (DP-08-b).
//
// Phase 07 contract (do not change, see
// `packages/agent-core/src/memory/consolidate/model-routing-port.ts`):
//   generateObject<T>({ task: "memory_consolidation", schema, prompt, maxOutputTokens? })
//     → Promise<{ object: T }>
//
// This adapter:
//   1. Picks a `ChosenModel` via `selectModel({ taskKind: "consolidation", ... })`.
//   2. Delegates to `invoker.invoke({ model, system: prompt, messages: [], schema, stopWhen })`.
//   3. Maps the invoker's `{ output, usage }` back to `{ object: output }`.

import type {
  ModelRoutingPort,
  ModelRoutingRequest,
  ModelRoutingResult,
} from "../memory/consolidate/model-routing-port.js";
import type { ChosenModel } from "./chosen-model.js";
import type { ModelInvokerPort } from "./model-invoker-port.js";
import { selectModel } from "./select-model.js";
import {
  ModelSelectionRequestSchema,
  type ModelTaskKind,
} from "./model-routing-request.js";

export interface CreateDefaultModelRoutingPortOptions {
  readonly invoker: ModelInvokerPort;
  /**
   * Optional org/employee model catalog. Forwarded to `selectModel`. The
   * default port always selects with `taskKind: "consolidation"` because
   * Phase 07's `ModelRoutingRequest.task` is the single literal
   * `"memory_consolidation"`; richer routing comes online when callers route
   * non-consolidation tasks through `selectModel` directly.
   */
  readonly registry?: readonly ChosenModel[];
}

// Phase 07 only sends `task: "memory_consolidation"`. We map that 1:1 to our
// `ModelTaskKind` literal. Future tasks (chat/plan/...) will not arrive via
// this adapter — they'll go through their own selectors at the caller layer.
const TASK_TO_TASK_KIND: Record<"memory_consolidation", ModelTaskKind> = {
  memory_consolidation: "consolidation",
};

export function createDefaultModelRoutingPort(
  options: CreateDefaultModelRoutingPortOptions,
): ModelRoutingPort {
  const { invoker, registry } = options;

  return {
    async generateObject<TOutput>(
      request: ModelRoutingRequest<TOutput>,
    ): Promise<ModelRoutingResult<TOutput>> {
      const taskKind = TASK_TO_TASK_KIND[request.task];
      // Re-validate selection input at the boundary. Phase 07's
      // `ModelRoutingRequest` is a plain TS interface — Zod parsing here
      // guards against runtime drift.
      const selectionInput = ModelSelectionRequestSchema.parse({
        taskKind,
        maxOutputTokens: request.maxOutputTokens,
      });

      const model = selectModel(selectionInput, registry);

      const invokeResult = await invoker.invoke<TOutput>({
        model,
        system: request.prompt,
        messages: [],
        schema: request.schema,
        stopWhen:
          request.maxOutputTokens !== undefined
            ? { tokenBudget: request.maxOutputTokens }
            : undefined,
      });

      return { object: invokeResult.output };
    },
  };
}
