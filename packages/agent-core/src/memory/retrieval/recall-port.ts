// P4 — recall data-plane port.
//
// agent-core owns memory *policy* (RRF fusion config, the post-fusion weight
// table, budget) but must NOT import Convex `_generated` (repo-architecture.md
// "must not drift"). The recall *action* is the data plane; the surface running
// the turn (cloud worker / desktop host) injects an adapter that calls it
// through the existing `runAction` seam. This port is the boundary.
//
// The port returns RRF-fused candidate rows + raw signals. agent-core's
// `runRecall` applies the weight table + budget on top — keeping product-policy
// weights out of Convex.

import { z } from "zod";
import { MemoryTypeSchema } from "../memory-store-port.js";

/** Raw signals the post-fusion weight table needs. Mirrors the Convex recall
 * action's `fusedCandidateValidator` shape (validated at this boundary). */
export const RecalledCandidateSchema = z.object({
  id: z.string().min(1),
  content: z.string(),
  type: MemoryTypeSchema,
  pinnedByUser: z.boolean(),
  rrfScore: z.number(),
  workspaceId: z.string().nullable().optional(),
  channel: z.string().nullable().optional(),
  appFacets: z.array(z.string()).optional(),
  sourceConversationId: z.string().nullable().optional(),
  supersededAt: z.number().nullable().optional(),
  lastConfirmedAt: z.number().nullable().optional(),
  lastAccessedAt: z.number().nullable().optional(),
});

export type RecalledCandidate = z.infer<typeof RecalledCandidateSchema>;

export const RecallResultSchema = z.object({
  candidates: z.array(RecalledCandidateSchema),
  vectorIncluded: z.boolean(),
});

export type RecallResult = z.infer<typeof RecallResultSchema>;

export interface RecallRequest {
  readonly employeeId: string;
  readonly query: string;
  readonly workspaceId?: string;
  readonly channel?: string;
  readonly limit?: number;
  readonly deadlineMs?: number;
}

/**
 * Data-plane recall. The adapter calls the Convex `memory.recall` action
 * through `runAction` and validates the response against
 * {@link RecallResultSchema} before returning it. Returns fused candidates;
 * never throws for an empty result (cold start returns `{ candidates: [] }`).
 */
export interface RecallPort {
  recall(request: RecallRequest): Promise<RecallResult>;
}
