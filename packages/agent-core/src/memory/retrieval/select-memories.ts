// Orchestrates `MemoryStorePort` + retrieval policy. The prompt builder in
// Phase 08 calls this to produce the "always loaded" memory slice for a turn.
// No I/O beyond the injected port; pure policy otherwise.

import { z } from "zod";
import {
  MemoryModalitySchema,
  MemoryTypeSchema,
  type MemoryItem,
  type MemoryStorePort,
} from "../memory-store-port.js";
import { MemoryScopeSchema, type MemoryScope } from "../scope.js";
import {
  STRUCTURED_RETRIEVAL_MAX_ITEMS,
  applyStructuredFilter,
  enforceAlwaysLoadedBudget,
  type AlwaysLoadedBudget,
  type StructuredRetrievalRequest,
} from "./retrieval-policy.js";

const StructuredRetrievalRequestSchema = z.object({
  scope: MemoryScopeSchema,
  query: z.string().optional(),
  type: MemoryTypeSchema.optional(),
  entity: z.string().min(1).optional(),
  modality: MemoryModalitySchema.optional(),
  limit: z.number().int().positive().max(STRUCTURED_RETRIEVAL_MAX_ITEMS).optional(),
});

export interface SelectMemoriesForContextInput {
  readonly store: MemoryStorePort;
  readonly scope: MemoryScope;
  readonly request: StructuredRetrievalRequest;
  readonly budget: AlwaysLoadedBudget;
  readonly now?: number;
}

/**
 * Pull a bounded, structured slice of memory for the current turn:
 *
 *   1. validate the request via Zod (defense in depth — most callers already
 *      validated at their own boundary)
 *   2. ask the store for up to `STRUCTURED_RETRIEVAL_MAX_ITEMS` rows scoped to
 *      `scope`, narrowed by `query` and `type`
 *   3. apply structured filters the store does not natively handle
 *      (`entity`, `modality`) and re-score
 *   4. enforce the always-loaded budget
 */
export async function selectMemoriesForContext(
  input: SelectMemoriesForContextInput,
): Promise<readonly MemoryItem[]> {
  const request = StructuredRetrievalRequestSchema.parse(input.request);

  const searched = await input.store.search(input.scope, {
    query: request.query ?? "",
    type: request.type ?? null,
    limit: STRUCTURED_RETRIEVAL_MAX_ITEMS,
  });

  const filtered = applyStructuredFilter(searched, {
    scope: request.scope,
    query: request.query,
    type: request.type,
    entity: request.entity,
    modality: request.modality,
    limit: request.limit,
  });

  const now = input.now ?? Date.now();
  return enforceAlwaysLoadedBudget(filtered, input.budget, now);
}
