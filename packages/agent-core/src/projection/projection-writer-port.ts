// Phase 08 Chunk 5: `ConvexProjectionWriter` port (DP-08-c).
//
// One method per harness projection-queue family. Each method receives a
// per-family input (the harness-typed event payload, parsed at the flush
// boundary) plus a stable `IdempotencyKey` derived from `(agentRunId, seq,
// itemKind)` on the queue item. Implementations must:
//
//   - Never throw for an expected failure mode — return `Result<void,
//     ProjectionError>` instead.
//   - Be idempotent in concert with the underlying Convex mutation's dedup
//     mechanism (`requestId`, `by_run_and_seq`, etc.). The
//     `IdempotencyKey` provided here is the agent-core dedup key; mappers
//     thread it into whichever mutation arg the target Convex function
//     already uses (`requestId`, `reqId`, etc.).
//   - Treat the input as already display-safe. The harness has redacted
//     tool args; mappers re-assert via Zod parse at the boundary.

import { z } from "zod";
import type { Result } from "../shared/result.js";
import type { ArtifactDraft } from "../artifact-promotion/artifact-draft.js";
import type { PromotedTaskDraft } from "../task-promotion/promoted-task-draft.js";
import type {
  ApprovalOrInterruptInput,
  ArtifactMetadataInput,
  AuditEventInput,
  DeliveryOutboxInput,
  MemoryMutationInput,
  MessageTimelineInput,
  ResultRefMetadataInput,
  TaskOrProjectInput,
} from "./event-mappers/family-inputs.js";
import type { ProjectionError } from "./projection-error.js";

// ---------------------------------------------------------------------------
// IdempotencyKey brand
// ---------------------------------------------------------------------------

/**
 * Stable per-item dedup key in the form `<agentRunId>:<seq>:<itemKind>`.
 * Bounded to 256 chars so it can flow through any Convex `v.string()` arg
 * (`requestId`, `reqId`, etc.) without truncation.
 */
declare const IdempotencyKeyBrand: unique symbol;
export type IdempotencyKey = string & { readonly [IdempotencyKeyBrand]: true };

const IDEMPOTENCY_KEY_MAX = 256;

export function isIdempotencyKey(value: string): value is IdempotencyKey {
  return value.length > 0 && value.length <= IDEMPOTENCY_KEY_MAX;
}

/**
 * Build an `IdempotencyKey` from the projection-queue item identity tuple.
 * Returns `null` if the resulting string exceeds the bound — the caller
 * should treat that as a `validation` error (no retry).
 */
export function buildIdempotencyKey(input: {
  agentRunId: string;
  seq: number;
  itemKind: string;
}): IdempotencyKey | null {
  const raw = `${input.agentRunId}:${input.seq}:${input.itemKind}`;
  if (!isIdempotencyKey(raw)) return null;
  return raw;
}

// ---------------------------------------------------------------------------
// ProjectionContext — supplied by the caller of `flushProjectionQueue`
// ---------------------------------------------------------------------------

// Bounded id strings. Convex `Id<T>` types are nominal at the Convex package
// boundary; agent-core treats them as opaque strings and the underlying
// mutation re-validates. This avoids a dep on `@revsmith/convex` for typed
// `Id<>` here (the depcruise rule allows it, but we keep `agent-core`'s
// public schemas string-typed for portability — see DP-08-c).
const BoundedIdSchema = z.string().min(1).max(128);

export const ProjectionContextSchema = z
  .object({
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    agentRunId: BoundedIdSchema,
    workflowRunId: BoundedIdSchema.optional(),
  })
  .strict();

export type ProjectionContext = z.infer<typeof ProjectionContextSchema>;

// ---------------------------------------------------------------------------
// Writer port
// ---------------------------------------------------------------------------

export interface ConvexProjectionWriter {
  writeMessageTimeline(
    input: MessageTimelineInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeTaskOrProject(
    input: TaskOrProjectInput | PromotedTaskDraft,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeArtifactMetadata(
    input: ArtifactMetadataInput | ArtifactDraft,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeResultRefMetadata(
    input: ResultRefMetadataInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeApprovalOrInterrupt(
    input: ApprovalOrInterruptInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeAuditEvent(
    input: AuditEventInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  writeDeliveryOutbox(
    input: DeliveryOutboxInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
  // P5 — desktop-origin memory edits → `internal.memory.*` (rev-assigned by the
  // P3 helper Convex-side; the row syncs back down via the delta pull).
  writeMemoryMutation(
    input: MemoryMutationInput,
    idempotencyKey: IdempotencyKey,
  ): Promise<Result<void, ProjectionError>>;
}
