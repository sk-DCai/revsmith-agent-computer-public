// Commit-boundary detection + batching (P2 — outbox/commit projection).
//
// Pure runtime mechanics: tracks a monotonic `commitSeq` per `agentRunId`,
// accumulates finalized message parts as they are persisted to SQLite, and on
// a COMMIT BOUNDARY emits ONE batch of "parts since the previous boundary".
//
// A commit boundary fires on the FIRST of (contract §2/§4):
//   - the assistant message finalizes (message boundary),
//   - the turn ends (including tool-only turns with no closing assistant
//     text),
//   - the agent suspends for an approval / user-input request.
//
// This module is product-light (repo-architecture.md: "commit-boundary
// mechanics → agent-harness"). It has NO Convex / agent-core / app deps — it
// only knows about the abstract notion of an accumulated "part". The desktop
// agent-host (composition) feeds it parts and enqueues the emitted batch into
// the SQLite projection queue; the agent-core mapper/writer turn the batch into
// the Convex `internalPersistBatch` call.
//
// R9 (Zod at the seam): callers validate the batch payload before it crosses
// the projection-queue boundary via `CommitBatchPayloadSchema`.

import { z } from "zod";

/**
 * The reasons a commit boundary fires. Closed union so callers exhaustively
 * handle each cause and so the emitted batch records WHY it was flushed (useful
 * for diagnostics + the contract §4 "tool parts without assistant text" case,
 * which is distinguished by `turn_end` / `suspend` with no `text` part).
 */
export const CommitBoundaryReasonSchema = z.enum([
  "assistant_message_finalized",
  "turn_end",
  "suspend",
]);

export type CommitBoundaryReason = z.infer<typeof CommitBoundaryReasonSchema>;

const CommitBatchRoleSchema = z.enum(["user", "assistant", "system", "tool"]);

const CommitBatchKindSchema = z.enum([
  "chat",
  "task",
  "plan",
  "tool",
  "approval",
  "artifact",
  "schedule",
  "system",
  "delivery",
]);

/**
 * A single finalized message part-group collected since the last commit
 * boundary.
 *
 * `role` / `kind` mirror the `messages` row shape; `uiParts` is the AI SDK
 * `UIMessage.parts` slice for this part-group (sanitized upstream via the
 * shared `sanitizeUiParts` helper before it reaches here). `messageId` ties the
 * part-group to its SQLite row so the batch writer can stamp `commit_seq` and
 * Convex can dedupe per `(agentRunId, commitSeq, partIndex)`.
 */
export const CommitBatchPartSchema = z
  .object({
    messageId: z.string().min(1),
    role: CommitBatchRoleSchema,
    kind: CommitBatchKindSchema,
    // AI SDK UIMessage.parts slice. Structural; the persist edge already
    // sanitized these. Kept `unknown[]` so the harness does not depend on the
    // AI SDK part union.
    uiParts: z.array(z.unknown()),
    // Optional dashboard idempotency key for this part-group (mirrors the
    // SQLite read-model `request_id`).
    requestId: z.string().min(1).optional(),
  })
  .strict();

export type CommitBatchPart = z.infer<typeof CommitBatchPartSchema>;

/**
 * The payload enqueued as ONE `message_timeline` projection item at a commit
 * boundary. Keyed by `agentRunId` + `commitSeq`; the idempotency key the queue
 * uses is `<agentRunId>:<commitSeq>:message_timeline` so a re-enqueue after a
 * crash collapses to a no-op (contract §7).
 */
export const CommitBatchPayloadSchema = z
  .object({
    agentRunId: z.string().min(1),
    commitSeq: z.number().int().positive(),
    conversationId: z.string().min(1),
    orgId: z.string().min(1),
    employeeId: z.string().min(1).optional(),
    taskId: z.string().min(1).optional(),
    reason: CommitBoundaryReasonSchema,
    parts: z.array(CommitBatchPartSchema),
  })
  .strict();

export type CommitBatchPayload = z.infer<typeof CommitBatchPayloadSchema>;

export interface CommitBoundaryContext {
  readonly agentRunId: string;
  readonly conversationId: string;
  readonly orgId: string;
  readonly employeeId?: string;
  readonly taskId?: string;
}

/**
 * Stateful, single-run commit-boundary tracker. NOT thread-safe; one instance
 * per `agentRunId`. Parts are accumulated via `addPart`; a boundary is taken
 * via `commit(reason)` which:
 *   - increments `commitSeq` (monotonic, starts at 1) ONLY when there are
 *     accumulated parts to flush;
 *   - returns the batch payload (or `null` when there is genuinely nothing to
 *     flush — e.g. a duplicate boundary with no new parts);
 *   - clears the accumulator.
 *
 * The "fires once per boundary" guarantee: `commit` is idempotent against an
 * empty accumulator — calling it twice in a row with no intervening `addPart`
 * returns the batch on the first call and `null` on the second.
 */
export interface CommitBoundaryTracker {
  addPart(part: CommitBatchPart): void;
  /**
   * Take a commit boundary. Returns the batch to enqueue, or `null` when there
   * is nothing to flush (no accumulated parts since the last boundary).
   */
  commit(reason: CommitBoundaryReason): CommitBatchPayload | null;
  /** Current commit sequence (0 before the first boundary). */
  currentCommitSeq(): number;
  /** Number of parts accumulated since the last boundary (for diagnostics). */
  pendingPartCount(): number;
}

export interface CreateCommitBoundaryTrackerOptions {
  readonly context: CommitBoundaryContext;
}

export function createCommitBoundaryTracker(
  options: CreateCommitBoundaryTrackerOptions,
): CommitBoundaryTracker {
  const { context } = options;
  // Accumulated parts since the last boundary. Replaced (never mutated in
  // place) on commit to keep the emitted batch immutable.
  let pending: CommitBatchPart[] = [];
  let commitSeq = 0;
  // De-dupe parts by messageId WITHIN the current boundary window: the live
  // projection re-flushes the same assistant message id as each sub-part
  // finalizes, and we only want the latest snapshot of that message in the
  // batch (mirrors the SQLite UPSERT-by-message_id semantics).
  const indexByMessageId = new Map<string, number>();

  return {
    addPart(part: CommitBatchPart): void {
      const parsed = CommitBatchPartSchema.parse(part);
      const existingIndex = indexByMessageId.get(parsed.messageId);
      if (existingIndex !== undefined) {
        // Replace the prior snapshot of this message in place (latest wins).
        pending = pending.map((p, i) => (i === existingIndex ? parsed : p));
        return;
      }
      indexByMessageId.set(parsed.messageId, pending.length);
      pending = [...pending, parsed];
    },

    commit(reason: CommitBoundaryReason): CommitBatchPayload | null {
      if (pending.length === 0) {
        // Nothing accumulated since the last boundary — a duplicate boundary or
        // a boundary with no new parts. Do NOT advance commitSeq or emit; this
        // is what makes "fires once per boundary" hold.
        return null;
      }
      commitSeq += 1;
      const batch: CommitBatchPayload = {
        agentRunId: context.agentRunId,
        commitSeq,
        conversationId: context.conversationId,
        orgId: context.orgId,
        ...(context.employeeId !== undefined
          ? { employeeId: context.employeeId }
          : {}),
        ...(context.taskId !== undefined ? { taskId: context.taskId } : {}),
        reason,
        parts: pending,
      };
      pending = [];
      indexByMessageId.clear();
      return batch;
    },

    currentCommitSeq(): number {
      return commitSeq;
    },

    pendingPartCount(): number {
      return pending.length;
    },
  };
}

/**
 * Build the projection-queue idempotency key for a commit batch. Mirrors the
 * queue's `<agentRunId>:<seq>:<itemKind>` convention with `seq = commitSeq` and
 * `itemKind = "message_timeline"`, so a re-enqueue after a crash collapses to a
 * no-op on the SQLite `idempotency_key` UNIQUE index (contract §7).
 */
export function commitBatchIdempotencyKey(batch: {
  readonly agentRunId: string;
  readonly commitSeq: number;
}): string {
  return `${batch.agentRunId}:${batch.commitSeq}:message_timeline`;
}
