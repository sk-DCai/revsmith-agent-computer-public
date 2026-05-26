// Phase 13 (Chunk 5): compose multiple `ArtifactPromotionPolicy` instances.
//
// `chainPolicies([a, b, c])` evaluates them left-to-right and returns
// the first `promote` decision; later policies are not consulted. If
// every policy skips, the LAST policy's skip reason is returned so
// callers see the most specific recommendation in chain order.
//
// Ordering matters because policies do not coordinate. Specifically:
//
//   - `createAutoPromoteUserFacingPolicy()` only gates on
//     `isUserFacing` and `sizeBytes` — it does NOT inspect
//     `explicitPromote`. If you put it BEFORE `createManualOnlyPolicy()`
//     in a chain, an `explicitPromote === true` candidate that is also
//     `isUserFacing === true` will be promoted by the auto policy and
//     the manual policy never runs. The behavior is the same (promote)
//     but the reason becomes "auto" rather than "manual".
//   - The recommended wiring is
//     `chainPolicies([createManualOnlyPolicy(), createAutoPromoteUserFacingPolicy()])`
//     so explicit promotes are attributed to the manual policy and
//     non-explicit user-facing candidates fall through to the auto
//     policy. This matches DP-13-i in PHASE_13_WORKING.md.

import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
  ArtifactPromotionPolicy,
} from "./artifact-promotion-policy.js";

export function chainPolicies(
  policies: readonly ArtifactPromotionPolicy[],
): ArtifactPromotionPolicy {
  if (policies.length === 0) {
    throw new Error("chainPolicies: requires at least one policy");
  }
  return {
    evaluate(
      input: ArtifactPromotionEvaluationInput,
    ): ArtifactPromotionDecision {
      let lastSkip: ArtifactPromotionDecision = {
        kind: "skip",
        reason: "no policies in chain",
      };
      for (const policy of policies) {
        const decision = policy.evaluate(input);
        if (decision.kind === "promote") {
          return decision;
        }
        lastSkip = decision;
      }
      return lastSkip;
    },
  };
}
