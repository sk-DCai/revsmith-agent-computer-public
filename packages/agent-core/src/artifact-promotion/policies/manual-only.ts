// Phase 08 Chunk 7 / Phase 13 (Chunk 5): manual-only artifact-promotion
// policy. Promotes only on `explicitPromote === true`.
//
// DP-08-e (LOCKED) keeps this as the default. Phase 13 extracted the
// `buildDraft`/`deriveTitle`/`deriveKind` helpers into
// `_shared/build-draft.ts` so the new auto-promote policy can produce
// identical drafts for the same inputs without copy/paste drift.

import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
  ArtifactPromotionPolicy,
} from "../artifact-promotion-policy.js";
import { buildDraft } from "./_shared/build-draft.js";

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
