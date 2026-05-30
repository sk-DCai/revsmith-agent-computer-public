// SQLite-backed `TaskDigestStore` (P6 — task digests, two-phase flow).
//
// Materializes the structural digest draft (written at task end, no LLM) and
// the fill-job status row into the v5 SQLite tables `task_digest_drafts` /
// `digest_jobs`. Mirrors the existing adapter pattern (sqlite-message-store.ts):
//   - async wrapper over synchronous better-sqlite3;
//   - Zod validation at the seam on every row read back (R9);
//   - expected failures return `Result<T, HarnessError>` via toStorageHarnessError.
//
// LOCKED (memory-and-tasks.md "Task digests — final-only"): a failed fill leaves
// the draft + a `failed` job HERE and never writes a partial Convex row. Retry
// is BOUNDED by MAX_DIGEST_JOB_ATTEMPTS — `listPendingJobs` stops surfacing a
// job once attempts hit the cap.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../runtime/errors.js";
import {
  DigestJobStatusSchema,
  MAX_DIGEST_JOB_ATTEMPTS,
  TaskDigestDraftInputSchema,
  TaskDigestOutcomeSchema,
  type DigestJobRow,
  type MarkDigestJobInput,
  type QueueDigestJobInput,
  type TaskDigestDraftInput,
  type TaskDigestDraftRow,
  type TaskDigestStore,
} from "../task-digest-store.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore } from "./sqlite-store.js";

interface DraftDbRow {
  readonly task_id: string;
  readonly conversation_id: string | null;
  readonly trigger_type: string | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly outcome: string | null;
  readonly apps_json: string | null;
  readonly entities_json: string | null;
  readonly artifacts_json: string | null;
  readonly created_at: string;
}

interface JobDbRow {
  readonly job_id: string;
  readonly task_id: string;
  readonly status: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly updated_at: string;
}

const UPSERT_DRAFT_SQL = `
INSERT INTO task_digest_drafts (
  task_id, conversation_id, trigger_type, started_at, ended_at, outcome,
  apps_json, entities_json, artifacts_json, created_at
) VALUES (
  @task_id, @conversation_id, @trigger_type, @started_at, @ended_at, @outcome,
  @apps_json, @entities_json, @artifacts_json, @created_at
)
ON CONFLICT(task_id) DO UPDATE SET
  conversation_id = excluded.conversation_id,
  trigger_type    = excluded.trigger_type,
  started_at      = excluded.started_at,
  ended_at        = excluded.ended_at,
  outcome         = excluded.outcome,
  apps_json       = excluded.apps_json,
  entities_json   = excluded.entities_json,
  artifacts_json  = excluded.artifacts_json
`;

const SELECT_DRAFT_SQL = `SELECT * FROM task_digest_drafts WHERE task_id = ?`;

// Idempotent queue: a duplicate jobId is a no-op (DO NOTHING) so re-queuing the
// same fill does not reset attempts / last_error.
const INSERT_JOB_SQL = `
INSERT INTO digest_jobs (job_id, task_id, status, attempts, last_error, updated_at)
VALUES (@job_id, @task_id, 'queued', 0, NULL, @updated_at)
ON CONFLICT(job_id) DO NOTHING
`;

const SELECT_JOB_SQL = `SELECT * FROM digest_jobs WHERE job_id = ?`;

const SELECT_PENDING_JOBS_SQL = `
SELECT * FROM digest_jobs
WHERE status IN ('queued', 'failed') AND attempts < @max_attempts
ORDER BY updated_at ASC
LIMIT @limit
`;

const TaskDigestDraftRowSchema = z.object({
  taskId: z.string().min(1),
  conversationId: z.string().optional(),
  triggerType: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  outcome: TaskDigestOutcomeSchema.optional(),
  apps: z.array(z.string()).optional(),
  entities: z.array(z.string()).optional(),
  artifacts: z.array(z.unknown()).optional(),
  createdAt: z.string().min(1),
});

const DigestJobRowSchema = z.object({
  jobId: z.string().min(1),
  taskId: z.string().min(1),
  status: DigestJobStatusSchema,
  attempts: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  updatedAt: z.string().min(1),
});

function parseJsonArray(raw: string | null): unknown[] | undefined {
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function mapDraftRow(
  row: DraftDbRow,
): Result<TaskDigestDraftRow, HarnessError> {
  const apps = parseJsonArray(row.apps_json);
  const entities = parseJsonArray(row.entities_json);
  const artifacts = parseJsonArray(row.artifacts_json);
  const parsed = TaskDigestDraftRowSchema.safeParse({
    taskId: row.task_id,
    conversationId: row.conversation_id ?? undefined,
    triggerType: row.trigger_type ?? undefined,
    startedAt: row.started_at ?? undefined,
    endedAt: row.ended_at ?? undefined,
    outcome: row.outcome ?? undefined,
    apps: apps?.filter((v): v is string => typeof v === "string"),
    entities: entities?.filter((v): v is string => typeof v === "string"),
    artifacts,
    createdAt: row.created_at,
  });
  if (!parsed.success) {
    return err({
      kind: "validation_error",
      path: ["task_digest_drafts"],
      message: parsed.error.message,
    });
  }
  return ok(parsed.data);
}

function mapJobRow(row: JobDbRow): Result<DigestJobRow, HarnessError> {
  const parsed = DigestJobRowSchema.safeParse({
    jobId: row.job_id,
    taskId: row.task_id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  });
  if (!parsed.success) {
    return err({
      kind: "validation_error",
      path: ["digest_jobs"],
      message: parsed.error.message,
    });
  }
  return ok(parsed.data);
}

export interface CreateSqliteTaskDigestStoreOptions {
  readonly store: SqliteStore;
  /** Override the wall clock (tests inject a deterministic ISO timestamp). */
  readonly now?: () => string;
}

export function createSqliteTaskDigestStore(
  options: CreateSqliteTaskDigestStoreOptions,
): TaskDigestStore {
  const { store } = options;
  const now = options.now ?? ((): string => new Date().toISOString());

  const upsertDraftStmt = store.prepare(UPSERT_DRAFT_SQL);
  const selectDraftStmt = store.prepare<[string], DraftDbRow>(SELECT_DRAFT_SQL);
  const insertJobStmt = store.prepare(INSERT_JOB_SQL);
  const selectJobStmt = store.prepare<[string], JobDbRow>(SELECT_JOB_SQL);
  const selectPendingStmt = store.prepare<
    { max_attempts: number; limit: number },
    JobDbRow
  >(SELECT_PENDING_JOBS_SQL);

  async function writeDraft(
    input: TaskDigestDraftInput,
  ): Promise<Result<void, HarnessError>> {
    const parsed = TaskDigestDraftInputSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        kind: "validation_error",
        path: ["taskDigestDraft"],
        message: parsed.error.message,
      });
    }
    const draft = parsed.data;
    try {
      upsertDraftStmt.run({
        task_id: draft.taskId,
        conversation_id: draft.conversationId ?? null,
        trigger_type: draft.triggerType ?? null,
        started_at: draft.startedAt ?? null,
        ended_at: draft.endedAt ?? null,
        outcome: draft.outcome ?? null,
        apps_json: draft.apps ? JSON.stringify(draft.apps) : null,
        entities_json: draft.entities ? JSON.stringify(draft.entities) : null,
        artifacts_json: draft.artifacts
          ? JSON.stringify(draft.artifacts)
          : null,
        created_at: now(),
      });
      return ok(undefined);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "writeDigestDraft" }));
    }
  }

  async function getDraft(
    taskId: string,
  ): Promise<Result<TaskDigestDraftRow | null, HarnessError>> {
    try {
      const row = selectDraftStmt.get(taskId);
      if (row === undefined) return ok(null);
      return mapDraftRow(row);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "getDigestDraft" }));
    }
  }

  async function queueJob(
    input: QueueDigestJobInput,
  ): Promise<Result<void, HarnessError>> {
    try {
      insertJobStmt.run({
        job_id: input.jobId,
        task_id: input.taskId,
        updated_at: now(),
      });
      return ok(undefined);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "queueDigestJob" }));
    }
  }

  async function markJob(
    input: MarkDigestJobInput,
  ): Promise<Result<void, HarnessError>> {
    try {
      // Read-modify-write inside one transaction so the bounded `attempts`
      // increment is atomic.
      store.transaction((tx) => {
        const current = tx
          .prepare<[string], JobDbRow>(SELECT_JOB_SQL)
          .get(input.jobId);
        if (current === undefined) {
          // No such job — nothing to mark. Not an error (idempotent).
          return;
        }
        const attempts =
          input.incrementAttempts === true
            ? current.attempts + 1
            : current.attempts;
        tx.prepare<
          { status: string; last_error: string | null; attempts: number; updated_at: string; job_id: string },
          unknown
        >(
          "UPDATE digest_jobs SET status = @status, last_error = @last_error, attempts = @attempts, updated_at = @updated_at WHERE job_id = @job_id",
        ).run({
          status: input.status,
          last_error: input.lastError ?? null,
          attempts,
          updated_at: now(),
          job_id: input.jobId,
        });
      });
      return ok(undefined);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "markDigestJob" }));
    }
  }

  async function getJob(
    jobId: string,
  ): Promise<Result<DigestJobRow | null, HarnessError>> {
    try {
      const row = selectJobStmt.get(jobId);
      if (row === undefined) return ok(null);
      return mapJobRow(row);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "getDigestJob" }));
    }
  }

  async function listPendingJobs(
    limit = 50,
  ): Promise<Result<ReadonlyArray<DigestJobRow>, HarnessError>> {
    try {
      const rows = selectPendingStmt.all({
        max_attempts: MAX_DIGEST_JOB_ATTEMPTS,
        limit,
      });
      const out: DigestJobRow[] = [];
      for (const row of rows) {
        const mapped = mapJobRow(row);
        if (mapped.isErr()) return err(mapped.error);
        out.push(mapped.value);
      }
      return ok(out);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "listPendingDigestJobs" }));
    }
  }

  return {
    writeDraft,
    getDraft,
    queueJob,
    markJob,
    getJob,
    listPendingJobs,
  };
}
