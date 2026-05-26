// Phase 08 Chunk 6: promotion-candidate event handler.
//
// `handlePromotionRequest` is the single entry point used by upstream
// callers (the Phase 06 `create_task` tool) to promote a candidate into
// a product task. It:
//   - validates the incoming event via Zod (boundary parse),
//   - runs the policy to get a `PromotionDecision`,
//   - on `defer`, returns `outcome: "deferred"` (no queue write),
//   - on `promote`, enqueues a `task_or_project` projection-queue item
//     keyed by `buildIdempotencyKey(agentRunId, derivedSeq,
//     "task_or_project")` so the in-memory queue's idempotency layer
//     dedupes a second promote of the same `(agentRunId, todoId ||
//     titleHash)` tuple.
//
// We do NOT call `flushProjectionQueue` here — that is a separate
// concern owned by the host process (apps/agent-worker or
// apps/desktop/electron/agent-host). This module only enqueues.
//
// Out-of-scope (Phase 14):
//   - The current `task-or-project-mapper.ts` only knows about run.*
//     lifecycle events and requires `context.taskId`. The promotion
//     queue item this handler emits carries the `PromotedTaskDraft`
//     directly so Phase 14's wired flusher can route it to
//     `internal.tasks.internalCreateForAgent`. Today the
//     promotion-queue item flows are tested via in-memory queue + this
//     handler in unit tests; the Convex side is not exercised here.

import type {
  ProjectionItemKind,
  ProjectionQueueItem,
  ProjectionQueuePort,
} from "@revsmith/agent-harness";
import { z } from "zod";
import { err, ok, type Result } from "../memory/write/result.js";
import type { ProjectionError } from "../projection/projection-error.js";
import {
  buildIdempotencyKey,
  type IdempotencyKey,
  type ProjectionContext,
} from "../projection/projection-writer-port.js";
import { fnv1a32 } from "../shared/fnv1a32.js";
import { extractHarnessQueueError } from "../shared/harness-error.js";
import {
  PromotedTaskDraftSchema,
  type PromotedTaskDraft,
} from "./promoted-task-draft.js";
import {
  PromotionEvaluationInputSchema,
  type TaskPromotionPolicy,
} from "./task-promotion-policy.js";

const TASK_OR_PROJECT_KIND: ProjectionItemKind = "task_or_project";

export const PromotionCandidateEventSchema = z
  .object({
    candidate: PromotionEvaluationInputSchema,
    createdAt: z.number().int().nonnegative(),
  })
  .strict();

export type PromotionCandidateEvent = z.infer<
  typeof PromotionCandidateEventSchema
>;

/** Outcome reported back to the caller. */
export type PromotionOutcome =
  | {
      readonly outcome: "promoted";
      readonly taskDraft: PromotedTaskDraft;
      readonly idempotencyKey: IdempotencyKey;
    }
  | {
      readonly outcome: "deferred";
      readonly reason: string;
    };

export interface HandlePromotionRequestOptions {
  readonly event: unknown;
  readonly policy: TaskPromotionPolicy;
  readonly queue: ProjectionQueuePort;
  readonly context: ProjectionContext;
  /**
   * Test seam for `itemId` generation; defaults to a
   * `(agentRunId, seq, kind)`-derived stable id so a second call with
   * the same inputs produces the same item id (FIFO dedup at the queue
   * layer).
   */
  readonly idFactory?: () => string;
}

function deriveSeq(candidateTitle: string, todoId: string | undefined): number {
  const key = todoId
    ? `todo:${todoId}:promote`
    : `title:${candidateTitle}:promote`;
  return fnv1a32(key);
}

function defaultIdFactory(
  agentRunId: string,
  seq: number,
  kind: ProjectionItemKind,
): string {
  return `promote-${agentRunId}-${seq}-${kind}`;
}

/**
 * Validate, evaluate, and (on promote) enqueue. Returns a typed
 * `Result<PromotionOutcome, ProjectionError>`. Validation failures are
 * surfaced as `kind: "validation"` ProjectionErrors with no retry.
 */
export async function handlePromotionRequest(
  options: HandlePromotionRequestOptions,
): Promise<Result<PromotionOutcome, ProjectionError>> {
  const eventParsed = PromotionCandidateEventSchema.safeParse(options.event);
  if (!eventParsed.success) {
    const first = eventParsed.error.issues[0];
    return err({
      kind: "validation",
      message: first
        ? `invalid promotion candidate event: ${first.message}`
        : "invalid promotion candidate event",
      field: first ? first.path.map(String).join(".") : undefined,
    });
  }

  const candidate = eventParsed.data.candidate;

  // Cross-check that the candidate's identity matches the projection
  // context. If the policy were ever fed a candidate from a different
  // agent run or org, the resulting Convex write would fail anyway —
  // we reject early as a `validation` error so the caller can fix the
  // wiring without re-enqueuing.
  if (
    candidate.orgId !== options.context.orgId ||
    candidate.employeeId !== options.context.employeeId ||
    candidate.agentRunId !== options.context.agentRunId
  ) {
    return err({
      kind: "validation",
      message:
        "promotion candidate identity does not match projection context",
    });
  }

  let decision;
  try {
    decision = options.policy.evaluate(candidate);
  } catch (caught: unknown) {
    return err({
      kind: "internal",
      message:
        caught instanceof Error
          ? `policy threw: ${caught.message}`
          : "policy threw unknown error",
    });
  }

  if (decision.kind === "defer") {
    return ok({ outcome: "deferred", reason: decision.reason });
  }

  // Re-parse the draft at the boundary — even though the policy already
  // built it, we want the boundary parse to be the single source of
  // truth for shape + bounds. This also catches a buggy custom policy.
  const draftParsed = PromotedTaskDraftSchema.safeParse(decision.draft);
  if (!draftParsed.success) {
    const first = draftParsed.error.issues[0];
    return err({
      kind: "validation",
      message: first
        ? `policy produced invalid task draft: ${first.message}`
        : "policy produced invalid task draft",
      field: first ? first.path.map(String).join(".") : undefined,
    });
  }
  const draft = draftParsed.data;

  const seq = deriveSeq(candidate.candidateTitle, candidate.todoId);
  const idempotencyKey = buildIdempotencyKey({
    agentRunId: options.context.agentRunId,
    seq,
    itemKind: TASK_OR_PROJECT_KIND,
  });
  if (idempotencyKey === null) {
    return err({
      kind: "validation",
      message: "cannot build idempotency key for promotion",
    });
  }

  const itemId = (options.idFactory ?? (() =>
    defaultIdFactory(options.context.agentRunId, seq, TASK_OR_PROJECT_KIND)))();

  const item: ProjectionQueueItem = {
    itemId,
    itemKind: TASK_OR_PROJECT_KIND,
    // The harness brands `agentRunId` as `string & $brand<"AgentRunId">`.
    // agent-core does not export the brand; the in-memory queue's
    // enqueue re-parses via `AgentRunIdSchema`, so the runtime string is
    // validated either way. Cast through the queue item shape.
    agentRunId: options.context.agentRunId as ProjectionQueueItem["agentRunId"],
    seq,
    idempotencyKey,
    payload: draft,
    enqueuedAt: new Date(eventParsed.data.createdAt).toISOString(),
  };

  const enqueueResult = await options.queue.enqueue(item);
  if (enqueueResult.isErr()) {
    return err(
      extractHarnessQueueError(
        enqueueResult.error,
        "queue rejected promotion item",
      ),
    );
  }

  return ok({ outcome: "promoted", taskDraft: draft, idempotencyKey });
}
