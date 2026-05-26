import { describe, expect, it } from "vitest";
import { chainPolicies } from "../chain-policies.js";
import { createManualOnlyPolicy } from "../policies/manual-only.js";
import { createAutoPromoteUserFacingPolicy } from "../policies/auto-promote-user-facing.js";
import { createNeverPromotePolicy } from "../policies/never.js";
import type { ArtifactPromotionEvaluationInput } from "../artifact-promotion-policy.js";

const baseInput: ArtifactPromotionEvaluationInput = {
  resultRefId: "ref-1",
  mimeType: "text/plain",
  sizeBytes: 1024,
  sourceToolName: "demo",
  isUserFacing: false,
  explicitPromote: false,
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
};

describe("chainPolicies", () => {
  it("returns the first promote decision and short-circuits", () => {
    const explicit: ArtifactPromotionEvaluationInput = {
      ...baseInput,
      explicitPromote: true,
    };

    const chained = chainPolicies([
      createManualOnlyPolicy(),
      createNeverPromotePolicy(),
    ]);

    const decision = chained.evaluate(explicit);
    expect(decision.kind).toBe("promote");
  });

  it("falls through to a later policy when the earlier policy skips", () => {
    const userFacing: ArtifactPromotionEvaluationInput = {
      ...baseInput,
      explicitPromote: false,
      isUserFacing: true,
    };

    const chained = chainPolicies([
      createManualOnlyPolicy(),
      createAutoPromoteUserFacingPolicy(),
    ]);

    const decision = chained.evaluate(userFacing);
    expect(decision.kind).toBe("promote");
  });

  it("returns the LAST skip reason when every policy skips", () => {
    const chained = chainPolicies([
      createManualOnlyPolicy(),
      createNeverPromotePolicy(),
    ]);

    const decision = chained.evaluate(baseInput);
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toBe("never_promote_test_policy");
  });

  it("throws when constructed with an empty chain", () => {
    expect(() => chainPolicies([])).toThrow(/at least one policy/);
  });
});
