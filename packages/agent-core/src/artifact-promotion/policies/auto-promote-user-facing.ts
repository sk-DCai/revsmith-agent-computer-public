// Phase 13 (Chunk 5 / DP-13-i): auto-promote-user-facing artifact policy.
//
// Promotes when:
//   - `isUserFacing === true`
//   - `sizeBytes <= maxSizeBytes` (default 4 MiB)
// otherwise skips.
//
// Composable with `createManualOnlyPolicy()` via `chainPolicies` — the
// usual wiring is `chainPolicies([manualOnly, autoPromoteUserFacing])`
// so explicit-promote always wins, and auto picks up the user-facing
// long tail. Order of the chain is the caller's responsibility.

import type {
  ArtifactPromotionDecision,
  ArtifactPromotionEvaluationInput,
  ArtifactPromotionPolicy,
} from "../artifact-promotion-policy.js";
import { buildDraft } from "./_shared/build-draft.js";

export const DEFAULT_AUTO_PROMOTE_MAX_BYTES = 4 * 1024 * 1024;

export interface AutoPromoteUserFacingOptions {
  /** Maximum payload size for auto-promotion. Defaults to 4 MiB. */
  readonly maxSizeBytes?: number;
}

export function createAutoPromoteUserFacingPolicy(
  options: AutoPromoteUserFacingOptions = {},
): ArtifactPromotionPolicy {
  const maxSizeBytes =
    options.maxSizeBytes ?? DEFAULT_AUTO_PROMOTE_MAX_BYTES;
  if (!Number.isInteger(maxSizeBytes) || maxSizeBytes < 0) {
    throw new Error(
      "createAutoPromoteUserFacingPolicy: maxSizeBytes must be a non-negative integer",
    );
  }
  return {
    evaluate(
      input: ArtifactPromotionEvaluationInput,
    ): ArtifactPromotionDecision {
      if (!input.isUserFacing) {
        return {
          kind: "skip",
          reason: "auto-promote requires isUserFacing === true",
        };
      }
      if (input.sizeBytes > maxSizeBytes) {
        return {
          kind: "skip",
          reason: `auto-promote skipped: size ${input.sizeBytes} exceeds ${maxSizeBytes}`,
        };
      }
      return { kind: "promote", draft: buildDraft(input) };
    },
  };
}
