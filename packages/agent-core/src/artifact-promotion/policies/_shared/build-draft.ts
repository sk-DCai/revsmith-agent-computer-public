// Phase 13 (Chunk 5): shared draft-builder helpers for artifact promotion
// policies. Extracted from `manual-only.ts` so the new auto-promote policy
// stays in lockstep with the manual policy without copy/paste drift.

import {
  ArtifactDraftSchema,
  type ArtifactDraft,
} from "../../artifact-draft.js";
import type { ArtifactPromotionEvaluationInput } from "../../artifact-promotion-policy.js";

export function deriveTitle(input: ArtifactPromotionEvaluationInput): string {
  const fromTool = input.sourceToolName
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (fromTool.length === 0) return "Promoted artifact";
  const head = fromTool.charAt(0).toUpperCase();
  return `${head}${fromTool.slice(1)}`.slice(0, 256);
}

export function deriveKind(mimeType: string): string {
  // Mirror Phase 08 manual-only: forward the top-level MIME bucket so
  // downstream UI has a reasonable category. Phase 13 keeps this
  // unchanged so manual + auto promotions produce identical drafts for
  // the same inputs.
  const slash = mimeType.indexOf("/");
  const head = slash >= 0 ? mimeType.slice(0, slash) : mimeType;
  return head.length > 0 ? head : "binary";
}

export function buildDraft(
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
