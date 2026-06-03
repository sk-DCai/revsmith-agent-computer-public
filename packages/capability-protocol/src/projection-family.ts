// Projection-family value schemas (pure zod, zero runtime deps).
//
// Re-homed DOWN from `@revsmith/agent-harness`
// (`projection/projection-queue.ts`) into the zod-only `capability-protocol`
// leaf so agent-core can validate / construct projection items without dragging
// the harness bare barrel (`better-sqlite3` / `@workflow/ai`). The harness
// re-exports these so every harness-internal importer keeps working unchanged.
//
// IMPORTANT (purity): only the PURE zod value schemas live here. The
// `ProjectionQueuePort` / `ProjectionFlushHandler` interfaces and the in-memory
// FIFO stay in the harness because they drag `neverthrow` + `HarnessError`,
// which would pollute this leaf's zero-runtime-dep purity (a later boundary
// slice flips the port to a core-owned `Result`).
//
// `AgentRunIdSchema` is the canonical branded run-id schema; the harness
// `runtime/run-config.ts` re-exports it so there is a single brand identity
// (`string & $brand<"AgentRunId">`) shared across the graph.

import { z } from "zod";

// Branded agent-run identifier. The brand is nominal by the brand string, so a
// `z.string().brand<"AgentRunId">()` declared anywhere is structurally the same
// type — this is the single canonical declaration; harness re-exports it.
export const AgentRunIdSchema = z.string().min(1).brand<"AgentRunId">();
export type AgentRunId = z.infer<typeof AgentRunIdSchema>;

export const ProjectionItemKindSchema = z.enum([
  "message_timeline",
  "approval_or_interrupt",
  "artifact_metadata",
  "result_ref_metadata",
  "task_or_project",
  "audit_event",
  "delivery_outbox",
  // P5 — desktop-origin memory edits project SQLite-first → outbox → Convex
  // (memory-and-tasks.md "Projection families": memory gets its OWN family — do
  // NOT overload `task_or_project`). The Convex side assigns `rev` (the P3
  // helper); the memory then syncs back down via the delta pull.
  "memory_mutation",
]);

export type ProjectionItemKind = z.infer<typeof ProjectionItemKindSchema>;

export const ProjectionQueueItemSchema = z.object({
  itemId: z.string().min(1),
  itemKind: ProjectionItemKindSchema,
  agentRunId: AgentRunIdSchema,
  seq: z.number().int().positive(),
  idempotencyKey: z.string().min(1).optional(),
  payload: z.unknown(),
  enqueuedAt: z.string().datetime(),
});

export type ProjectionQueueItem = z.infer<typeof ProjectionQueueItemSchema>;
