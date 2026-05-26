// Phase 13 (Chunk 5): glue between the harness `result-ref.promoted`
// event and the artifact-promotion candidate event consumed by
// `handleArtifactPromotion(...)`.
//
// The harness payload (`ResultRefPromotedPayloadSchema`) only carries
// `{refId, fromKind, toKind}`. To build an
// `ArtifactPromotionEvaluationInput` the mapper needs the per-ref
// metadata the agent-host already knows: mimeType, sizeBytes, the source
// tool, and whether the ref is user-facing. The caller (the agent-host
// stream consumer wired in Phase 14) reads those from the
// `ResultRefStore.preview()` result before invoking this mapper.
//
// This module is pure — no IO, no Convex.

import { z } from "zod";
import { err, ok, type Result } from "../../memory/write/result.js";
import type {
  ArtifactPromotionCandidateEvent,
} from "../../artifact-promotion/promotion-handler.js";
import type { ProjectionContext } from "../projection-writer-port.js";

const BoundedIdSchema = z.string().min(1).max(128);
const MimeTypeSchema = z.string().trim().min(1).max(256);
const ToolNameSchema = z.string().trim().min(1).max(128);

// Caller-supplied metadata. The agent-host pulls this from the
// `ResultRefStore.preview()` row + the originating tool descriptor.
export const ResultRefPromotionMetadataSchema = z
  .object({
    mimeType: MimeTypeSchema,
    sizeBytes: z
      .number()
      .int()
      .nonnegative()
      .max(32 * 1024 * 1024 * 1024),
    sourceToolName: ToolNameSchema,
    isUserFacing: z.boolean(),
    explicitPromote: z.boolean(),
    toolCallId: BoundedIdSchema.optional(),
  })
  .strict();

export type ResultRefPromotionMetadata = z.infer<
  typeof ResultRefPromotionMetadataSchema
>;

// Subset of the harness `ResultRefPromotedPayload` we actually consume.
// Importing the harness schema directly is allowed by depcruise but we
// keep this typed locally so the mapper does not block on harness Zod
// version drift.
export const ResultRefPromotedPayloadShapeSchema = z
  .object({
    refId: BoundedIdSchema,
    fromKind: z.string().min(1).max(64).optional(),
    toKind: z.string().min(1).max(64).optional(),
  })
  .strict();

export type ResultRefPromotedPayloadShape = z.infer<
  typeof ResultRefPromotedPayloadShapeSchema
>;

export type ResultRefPromotionMapperError =
  | { readonly kind: "invalid_payload"; readonly message: string }
  | { readonly kind: "invalid_metadata"; readonly message: string };

export interface MapResultRefPromotedInput {
  readonly payload: unknown;
  readonly metadata: unknown;
  readonly context: ProjectionContext;
  /** Defaults to `Date.now()` so deterministic tests can pin the clock. */
  readonly createdAt?: number;
}

/**
 * Builds an `ArtifactPromotionCandidateEvent` from a harness
 * `result-ref.promoted` event and the agent-host's per-ref metadata.
 * The output is consumed by `handleArtifactPromotion(...)`.
 */
export function mapResultRefPromotedToArtifactCandidate(
  input: MapResultRefPromotedInput,
): Result<ArtifactPromotionCandidateEvent, ResultRefPromotionMapperError> {
  const payloadParsed =
    ResultRefPromotedPayloadShapeSchema.safeParse(input.payload);
  if (!payloadParsed.success) {
    const first = payloadParsed.error.issues[0];
    return err({
      kind: "invalid_payload",
      message: first
        ? `invalid result-ref.promoted payload: ${first.message}`
        : "invalid result-ref.promoted payload",
    });
  }
  const metadataParsed =
    ResultRefPromotionMetadataSchema.safeParse(input.metadata);
  if (!metadataParsed.success) {
    const first = metadataParsed.error.issues[0];
    return err({
      kind: "invalid_metadata",
      message: first
        ? `invalid result-ref promotion metadata: ${first.message}`
        : "invalid result-ref promotion metadata",
    });
  }

  const payload = payloadParsed.data;
  const meta = metadataParsed.data;
  const ctx = input.context;

  const event: ArtifactPromotionCandidateEvent = {
    candidate: {
      resultRefId: payload.refId,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      sourceToolName: meta.sourceToolName,
      isUserFacing: meta.isUserFacing,
      explicitPromote: meta.explicitPromote,
      orgId: ctx.orgId,
      employeeId: ctx.employeeId,
      agentRunId: ctx.agentRunId,
      conversationId: ctx.conversationId,
      taskId: ctx.taskId,
      toolCallId: meta.toolCallId,
    },
    createdAt: input.createdAt ?? Date.now(),
  };
  return ok(event);
}
