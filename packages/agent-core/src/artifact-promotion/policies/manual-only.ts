// Phase 08 Chunk 7: manual-only artifact-promotion policy.
//
// DP-08-e (LOCKED): promote only on `explicitPromote === true`. Every
// other input — auto-detected user-facing artifacts, tool-emitted
// previews, large blobs — must skip with a descriptive reason. This
// matches `artifact-lifecycle-contract.md` which states that promotion
// is explicit; auto-promotion is a Phase 09 / Phase 13 follow-up.
//
// Phase 09 / Phase 13: add policy-driven and auto-promotion variants
// (large outputs, user-facing tool replies, scheduled artifact stamps).

import {
  ArtifactDraftSchema,
  type ArtifactDraft,
} from "../artifact-draft.js";
import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
  ArtifactPromotionPolicy,
} from "../artifact-promotion-policy.js";

// The default title is derived from the source tool name when the
// candidate carries no other display string. Tools name themselves with
// snake_case identifiers per `naming-and-style-contract.md`; turning
// `csv_export` into `Csv export` is enough for Phase 08 — Phase 13 will
// inject richer titles via the preview pipeline.
function deriveTitle(input: ArtifactPromotionEvaluationInput): string {
  const fromTool = input.sourceToolName
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (fromTool.length === 0) return "Promoted artifact";
  const head = fromTool.charAt(0).toUpperCase();
  return `${head}${fromTool.slice(1)}`.slice(0, 256);
}

function deriveKind(mimeType: string): string {
  // The harness `artifact.created` payload uses a free-form `kind`
  // field; we mirror that spelling. Convex `internalCreatePreview`
  // accepts any string. For Phase 08 we forward the top-level MIME
  // type (`image`, `application`, `text`, ...) so downstream UI has a
  // reasonable bucket. Phase 13 will refine this.
  const slash = mimeType.indexOf("/");
  const head = slash >= 0 ? mimeType.slice(0, slash) : mimeType;
  return head.length > 0 ? head : "binary";
}

function buildDraft(
  input: ArtifactPromotionEvaluationInput,
): ArtifactDraft {
  return ArtifactDraftSchema.parse({
    orgId: input.orgId,
    employeeId: input.employeeId,
    conversationId: input.conversationId,
    taskId: input.taskId,
    title: deriveTitle(input),
    summary: "",
    kind: deriveKind(input.mimeType),
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    sourceTool: input.sourceToolName,
    provenance: {
      agentRunId: input.agentRunId,
      resultRefId: input.resultRefId,
      toolCallId: input.toolCallId,
    },
  });
}

export function createManualOnlyPolicy(): ArtifactPromotionPolicy {
  return {
    evaluate(
      input: ArtifactPromotionEvaluationInput,
    ): ArtifactPromotionDecision {
      if (input.explicitPromote) {
        return { kind: "promote", draft: buildDraft(input) };
      }
      return {
        kind: "skip",
        reason: "manual-only policy requires explicitPromote === true",
      };
    },
  };
}
