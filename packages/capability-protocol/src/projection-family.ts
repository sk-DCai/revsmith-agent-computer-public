// Projection-family schemas and structural boundary contracts (zero runtime deps).
//
// Re-homed DOWN from `@revsmith/agent-harness`
// (`projection/projection-queue.ts`) into the protocol-only `capability-protocol`
// leaf so agent-core can validate / construct projection items without dragging
// the harness bare barrel (`better-sqlite3` / `@workflow/ai`). The harness
// re-exports these so every harness-internal importer keeps working unchanged.
//
// IMPORTANT (purity): this leaf owns the zod value schemas plus the neutral,
// structural projection queue port. The port is deliberately Result-library
// agnostic so agent-core can consume queues and agent-harness can implement them
// without either package importing the other through a cycle.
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

/**
 * Structural queue result accepted by projection code.
 *
 * Concrete queues may use richer result implementations internally. The shared
 * port depends only on the tiny surface callers actually need: `isOk`, `isErr`,
 * and the corresponding `value` / `error` payload after narrowing.
 * `neverthrow.Result` satisfies this shape without making the protocol package
 * depend on `neverthrow`.
 */
export type ProjectionQueueResult<T = void, E = unknown> =
  | ProjectionQueueOk<T, E>
  | ProjectionQueueErr<T, E>;

export interface ProjectionQueueOk<T = void, E = unknown> {
  readonly value: T;
  isOk(): this is ProjectionQueueOk<T, E>;
  isErr(): this is ProjectionQueueErr<T, E>;
}

export interface ProjectionQueueErr<T = void, E = unknown> {
  readonly error: E;
  isOk(): this is ProjectionQueueOk<T, E>;
  isErr(): this is ProjectionQueueErr<T, E>;
}

export interface ProjectionFlushOptions {
  readonly maxBatch?: number;
}

export interface ProjectionFlushResult {
  readonly flushed: number;
  readonly failed: number;
}

export type ProjectionFlushHandler<E = unknown> = (
  items: ReadonlyArray<ProjectionQueueItem>,
) => Promise<ProjectionQueueResult<void, E>>;

export interface ProjectionQueuePort<E = unknown> {
  enqueue(
    item: ProjectionQueueItem,
  ): Promise<ProjectionQueueResult<void, E>>;
  flush(
    handler: ProjectionFlushHandler<E>,
    opts?: ProjectionFlushOptions,
  ): Promise<ProjectionQueueResult<ProjectionFlushResult, E>>;
  deadCount(): Promise<ProjectionQueueResult<number, E>>;
}
