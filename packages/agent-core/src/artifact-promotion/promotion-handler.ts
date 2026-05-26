// Phase 08 Chunk 7: artifact-promotion candidate event handler.
//
// `handleArtifactPromotion` is the single entry point for upstream
// callers (Phase 06 tools that emit `result-ref.promoted` /
// `artifact.created` candidates) to promote a candidate into a product
// artifact. It mirrors the task-promotion handler at
// `task-promotion/promotion-handler.ts`:
//
//   - validates the incoming candidate event via Zod (boundary parse),
//   - cross-checks orgId / employeeId / agentRunId against the
//     ProjectionContext (rejects mismatched candidates as `validation`),
//   - runs the policy to get an `ArtifactPromotionDecision`,
//   - on `skip`, returns `outcome: "skipped"` with the reason (no
//     queue write),
//   - on `promote`, re-parses the draft at the boundary, derives a
//     deterministic seq (FNV-1a of resultRefId or `toolCallId:resultRefId`
//     when both are present), builds an `IdempotencyKey`, and enqueues
//     an `artifact_metadata` projection-queue item via
//     `ProjectionQueuePort`.
//
// We do NOT call `flushProjectionQueue` here — that is owned by the
// host process (apps/agent-worker or apps/desktop/electron/agent-host).
// This module only enqueues.
//
// Phase 14: the current `artifact-metadata-mapper.ts` only knows about
// `artifact.created/updated/completed` lifecycle events and lacks the
// title/mime/size fields the promotion path produces. The promotion
// queue item this handler emits carries the `ArtifactDraft` directly so
// Phase 14's wired flusher can route it to
// `internal.artifacts.internalCreatePreview` /
// `internal.artifacts.internalCreate`. Today the promotion-queue item
// flow is exercised end-to-end via in-memory queue + this handler in
// unit tests; the Convex side is not exercised here.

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
  ArtifactDraftSchema,
  type ArtifactDraft,
} from "./artifact-draft.js";
import {
  ArtifactPromotionEvaluationInputSchema,
  type ArtifactPromotionPolicy,
} from "./artifact-promotion-policy.js";

const ARTIFACT_METADATA_KIND: ProjectionItemKind = "artifact_metadata";

export const ArtifactPromotionCandidateEventSchema = z
  .object({
    candidate: ArtifactPromotionEvaluationInputSchema,
    createdAt: z.number().int().nonnegative(),
  })
  .strict();

export type ArtifactPromotionCandidateEvent = z.infer<
  typeof ArtifactPromotionCandidateEventSchema
>;

/** Outcome reported back to the caller. */
export type ArtifactPromotionOutcome =
  | {
      readonly outcome: "promoted";
      readonly artifactDraft: ArtifactDraft;
      readonly idempotencyKey: IdempotencyKey;
    }
  | {
      readonly outcome: "skipped";
      readonly reason: string;
    };

export interface HandleArtifactPromotionOptions {
  readonly event: unknown;
  readonly policy: ArtifactPromotionPolicy;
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

function deriveSeq(
  resultRefId: string,
  toolCallId: string | undefined,
): number {
  // We always include `resultRefId` so two promotes of the same logical
  // resource collapse. When the tool call id is present we anchor the
  // seq to the (toolCall, resultRef) pair so distinct tool calls that
  // independently emit the same resultRef keep distinct queue items.
  const key = toolCallId
    ? `tc:${toolCallId}:rr:${resultRefId}:promote`
    : `rr:${resultRefId}:promote`;
  return fnv1a32(key);
}

function defaultIdFactory(
  agentRunId: string,
  seq: number,
  kind: ProjectionItemKind,
): string {
  return `artifact-promote-${agentRunId}-${seq}-${kind}`;
}

/**
 * Validate, evaluate, and (on promote) enqueue. Returns a typed
 * `Result<ArtifactPromotionOutcome, ProjectionError>`. Validation
 * failures are surfaced as `kind: "validation"` ProjectionErrors with
 * no retry.
 */
export async function handleArtifactPromotion(
  options: HandleArtifactPromotionOptions,
): Promise<Result<ArtifactPromotionOutcome, ProjectionError>> {
  const eventParsed = ArtifactPromotionCandidateEventSchema.safeParse(
    options.event,
  );
  if (!eventParsed.success) {
    const first = eventParsed.error.issues[0];
    return err({
      kind: "validation",
      message: first
        ? `invalid artifact-promotion candidate event: ${first.message}`
        : "invalid artifact-promotion candidate event",
      field: first ? first.path.map(String).join(".") : undefined,
    });
  }

  const candidate = eventParsed.data.candidate;

  // Cross-check identity against the projection context. A candidate
  // pointing at a different agent run or org would fail at the Convex
  // boundary anyway; we reject early as `validation` so the caller can
  // fix the wiring without re-enqueuing.
  if (
    candidate.orgId !== options.context.orgId ||
    candidate.employeeId !== options.context.employeeId ||
    candidate.agentRunId !== options.context.agentRunId
  ) {
    return err({
      kind: "validation",
      message:
        "artifact-promotion candidate identity does not match projection context",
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

  if (decision.kind === "skip") {
    return ok({ outcome: "skipped", reason: decision.reason });
  }

  // Re-parse the draft at the boundary — even though the policy already
  // built it, the boundary parse is the single source of truth for
  // shape + bounds. Catches a buggy custom policy.
  const draftParsed = ArtifactDraftSchema.safeParse(decision.draft);
  if (!draftParsed.success) {
    const first = draftParsed.error.issues[0];
    return err({
      kind: "validation",
      message: first
        ? `policy produced invalid artifact draft: ${first.message}`
        : "policy produced invalid artifact draft",
      field: first ? first.path.map(String).join(".") : undefined,
    });
  }
  const draft = draftParsed.data;

  const seq = deriveSeq(candidate.resultRefId, candidate.toolCallId);
  const idempotencyKey = buildIdempotencyKey({
    agentRunId: options.context.agentRunId,
    seq,
    itemKind: ARTIFACT_METADATA_KIND,
  });
  if (idempotencyKey === null) {
    return err({
      kind: "validation",
      message: "cannot build idempotency key for artifact promotion",
    });
  }

  const itemId = (options.idFactory ?? (() =>
    defaultIdFactory(
      options.context.agentRunId,
      seq,
      ARTIFACT_METADATA_KIND,
    )))();

  const item: ProjectionQueueItem = {
    itemId,
    itemKind: ARTIFACT_METADATA_KIND,
    // The harness brands `agentRunId`; agent-core does not export the
    // brand. The in-memory queue's enqueue re-parses via
    // `AgentRunIdSchema`, so the runtime string is validated there.
    // Cast through the queue item shape.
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
        "queue rejected artifact-promotion item",
      ),
    );
  }

  return ok({ outcome: "promoted", artifactDraft: draft, idempotencyKey });
}
