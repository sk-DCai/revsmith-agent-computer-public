// P6 — task-digest draft + job store port (agent-harness local-state).
//
// memory-and-tasks.md "Task digests (LOCKED — final-only)": the two-phase flow
// that keeps offline desktop with an immediate local record while never writing
// a half-empty Convex row.
//
//   1. At `task.endedAt`, write the STRUCTURAL draft (no LLM) → instant local
//      UI record.
//   2. Queue a `digestJobs` row. The LLM fill + gateway embed run Convex-side.
//   3. On success, Convex projects ONE final `taskDigests` row + the job is
//      marked `done` here.
//   4. On failure, the job is marked `failed` (BOUNDED retry) — never a partial
//      Convex digest.
//
// This is the LOCAL half (drafts + jobs in SQLite). The Convex fill action lives
// in `packages/convex`. The draft-write mechanics belong here per the boundary
// split (P6 doc "SQLite drafts/jobs + the draft-write mechanics → agent-harness
// local-state").

import { z } from "zod";
import type { Result } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";

export const TaskDigestOutcomeSchema = z.enum([
  "success",
  "failure",
  "partial",
]);

export type TaskDigestOutcome = z.infer<typeof TaskDigestOutcomeSchema>;

export const DigestJobStatusSchema = z.enum([
  "queued",
  "running",
  "failed",
  "done",
]);

export type DigestJobStatus = z.infer<typeof DigestJobStatusSchema>;

// BOUNDED retry (Risk 4 in the P6 doc): a permanently-failing fill leaves the
// draft + a `failed` job, never a junk Convex row. After this many attempts the
// job stays `failed` and is not re-dispatched.
export const MAX_DIGEST_JOB_ATTEMPTS = 5 as const;

const BoundedIdSchema = z.string().min(1).max(128);
const ShortStringSchema = z.string().max(256);

/** Structural digest draft written at task end (no LLM). */
export interface TaskDigestDraft {
  readonly taskId: string;
  readonly conversationId?: string;
  readonly triggerType?: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly outcome?: TaskDigestOutcome;
  readonly apps?: ReadonlyArray<string>;
  readonly entities?: ReadonlyArray<string>;
  readonly artifacts?: ReadonlyArray<unknown>;
}

export const TaskDigestDraftInputSchema = z
  .object({
    taskId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    triggerType: ShortStringSchema.optional(),
    startedAt: ShortStringSchema.optional(),
    endedAt: ShortStringSchema.optional(),
    outcome: TaskDigestOutcomeSchema.optional(),
    apps: z.array(z.string().max(256)).max(64).optional(),
    entities: z.array(z.string().max(256)).max(128).optional(),
    artifacts: z.array(z.unknown()).max(64).optional(),
  })
  .strict();

export type TaskDigestDraftInput = z.infer<typeof TaskDigestDraftInputSchema>;

/** A persisted digest draft row (read back). */
export interface TaskDigestDraftRow extends TaskDigestDraft {
  readonly createdAt: string;
}

/** A persisted digest fill-job row. */
export interface DigestJobRow {
  readonly jobId: string;
  readonly taskId: string;
  readonly status: DigestJobStatus;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export interface QueueDigestJobInput {
  readonly jobId: string;
  readonly taskId: string;
}

export interface MarkDigestJobInput {
  readonly jobId: string;
  readonly status: DigestJobStatus;
  /** Set on a `failed` transition; recorded for observability. */
  readonly lastError?: string;
  /** When true, bump `attempts` (set on a `running`→`failed` retry). */
  readonly incrementAttempts?: boolean;
}

/**
 * Local-state store for the two-phase task-digest flow. The draft is the
 * immediate local record; the job tracks the off-path Convex fill.
 */
export interface TaskDigestStore {
  /**
   * Write the structural draft at task end. UPSERT by `taskId` so a re-run of
   * the same task end is idempotent (a duplicate task-end is a no-op overwrite).
   */
  writeDraft(
    input: TaskDigestDraftInput,
  ): Promise<Result<void, HarnessError>>;

  /** Read a draft back by task id (null when absent). */
  getDraft(
    taskId: string,
  ): Promise<Result<TaskDigestDraftRow | null, HarnessError>>;

  /**
   * Queue a fill job for a task. UPSERT by `jobId` so enqueuing the same job id
   * twice is a no-op (idempotent — a duplicate queue does not reset attempts).
   */
  queueJob(
    input: QueueDigestJobInput,
  ): Promise<Result<void, HarnessError>>;

  /** Transition a job's status (and optionally bump bounded `attempts`). */
  markJob(input: MarkDigestJobInput): Promise<Result<void, HarnessError>>;

  /** Read a job back by id (null when absent). */
  getJob(jobId: string): Promise<Result<DigestJobRow | null, HarnessError>>;

  /**
   * List jobs that are still actionable (`queued` / `failed` with attempts <
   * MAX_DIGEST_JOB_ATTEMPTS), oldest first. Used by the off-path dispatcher.
   */
  listPendingJobs(
    limit?: number,
  ): Promise<Result<ReadonlyArray<DigestJobRow>, HarnessError>>;
}
