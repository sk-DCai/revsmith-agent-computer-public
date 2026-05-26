import { describe, expect, it } from "vitest";
import { createNeverPromotePolicy } from "../policies/never.js";
import type { ArtifactPromotionEvaluationInput } from "../artifact-promotion-policy.js";

const baseInput: ArtifactPromotionEvaluationInput = {
  resultRefId: "ref-1",
  mimeType: "application/pdf",
  sizeBytes: 1,
  sourceToolName: "csv_export",
  isUserFacing: true,
  explicitPromote: true,
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
};

describe("never-promote artifact policy", () => {
  const policy = createNeverPromotePolicy();

  it("returns skip even when explicitPromote is true", () => {
    const decision = policy.evaluate(baseInput);
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toBe("never_promote_test_policy");
  });

  it("returns skip when explicitPromote is false", () => {
    const decision = policy.evaluate({
      ...baseInput,
      explicitPromote: false,
    });
    expect(decision.kind).toBe("skip");
  });

  it("never throws regardless of input shape", () => {
    expect(() =>
      policy.evaluate({
        ...baseInput,
        sizeBytes: 0,
        isUserFacing: false,
      }),
    ).not.toThrow();
  });
});
