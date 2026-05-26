// Phase 08 Chunk 7: never-promote artifact-promotion policy (test helper).
//
// Always returns a `skip` decision. Used by tests that exercise the
// handler's skip branch without depending on the manual-only policy's
// boolean conditions.

import type {
  ArtifactPromotionDecision,
  ArtifactPromotionPolicy,
} from "../artifact-promotion-policy.js";

const NEVER_PROMOTE_REASON = "never_promote_test_policy";

export function createNeverPromotePolicy(): ArtifactPromotionPolicy {
  return {
    evaluate(): ArtifactPromotionDecision {
      return { kind: "skip", reason: NEVER_PROMOTE_REASON };
    },
  };
}
