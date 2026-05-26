import { describe, expect, it } from "vitest";
import {
  createAutoPromoteUserFacingPolicy,
  DEFAULT_AUTO_PROMOTE_MAX_BYTES,
} from "../policies/auto-promote-user-facing.js";
import type { ArtifactPromotionEvaluationInput } from "../artifact-promotion-policy.js";

const baseInput: ArtifactPromotionEvaluationInput = {
  resultRefId: "ref-1",
  mimeType: "image/png",
  sizeBytes: 64_000,
  sourceToolName: "render_chart",
  isUserFacing: true,
  explicitPromote: false,
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
};

describe("auto-promote-user-facing policy", () => {
  const policy = createAutoPromoteUserFacingPolicy();

  it("promotes a small user-facing candidate without explicitPromote", () => {
    const decision = policy.evaluate(baseInput);
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.kind).toBe("image");
    expect(decision.draft.title).toBe("Render chart");
    expect(decision.draft.provenance.agentRunId).toBe("run-1");
  });

  it("skips when isUserFacing is false", () => {
    const decision = policy.evaluate({
      ...baseInput,
      isUserFacing: false,
    });
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toMatch(/isUserFacing/);
  });

  it("skips when sizeBytes exceeds the default cap", () => {
    const decision = policy.evaluate({
      ...baseInput,
      sizeBytes: DEFAULT_AUTO_PROMOTE_MAX_BYTES + 1,
    });
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toMatch(/exceeds/);
  });

  it("honors a caller-supplied maxSizeBytes override", () => {
    const tightPolicy = createAutoPromoteUserFacingPolicy({
      maxSizeBytes: 100,
    });
    const decision = tightPolicy.evaluate({
      ...baseInput,
      sizeBytes: 200,
    });
    expect(decision.kind).toBe("skip");
  });

  it("permits a 0-byte payload (empty file)", () => {
    const decision = policy.evaluate({
      ...baseInput,
      sizeBytes: 0,
    });
    expect(decision.kind).toBe("promote");
  });

  it("rejects negative maxSizeBytes at construction time", () => {
    expect(() =>
      createAutoPromoteUserFacingPolicy({ maxSizeBytes: -1 }),
    ).toThrow();
  });
});
