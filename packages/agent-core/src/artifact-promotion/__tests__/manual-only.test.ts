import { describe, expect, it } from "vitest";
import { createManualOnlyPolicy } from "../policies/manual-only.js";
import {
  ArtifactPromotionEvaluationInputSchema,
  type ArtifactPromotionEvaluationInput,
} from "../artifact-promotion-policy.js";

const baseInput: ArtifactPromotionEvaluationInput = {
  resultRefId: "ref-1",
  mimeType: "application/pdf",
  sizeBytes: 12_345,
  sourceToolName: "csv_export",
  isUserFacing: true,
  explicitPromote: true,
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  taskId: "task-1",
  toolCallId: "tc-7",
};

describe("ArtifactPromotionEvaluationInputSchema", () => {
  it("rejects negative sizeBytes", () => {
    const parsed = ArtifactPromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      sizeBytes: -1,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects empty resultRefId", () => {
    const parsed = ArtifactPromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      resultRefId: "",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects unknown extra fields (strict)", () => {
    const parsed = ArtifactPromotionEvaluationInputSchema.safeParse({
      ...baseInput,
      bonus: "nope",
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts a valid candidate", () => {
    const parsed = ArtifactPromotionEvaluationInputSchema.safeParse(baseInput);
    expect(parsed.success).toBe(true);
  });
});

describe("manual-only artifact-promotion policy", () => {
  const policy = createManualOnlyPolicy();

  it("promotes when explicitPromote is true", () => {
    const decision = policy.evaluate(baseInput);
    expect(decision.kind).toBe("promote");
    if (decision.kind !== "promote") return;
    expect(decision.draft.title.length).toBeGreaterThan(0);
    expect(decision.draft.kind).toBe("application");
    expect(decision.draft.mimeType).toBe("application/pdf");
    expect(decision.draft.sizeBytes).toBe(12_345);
    expect(decision.draft.sourceTool).toBe("csv_export");
    expect(decision.draft.status).toBe("draft");
    expect(decision.draft.provenance.agentRunId).toBe("run-1");
    expect(decision.draft.provenance.resultRefId).toBe("ref-1");
    expect(decision.draft.provenance.toolCallId).toBe("tc-7");
  });

  it("derives a human-friendly title from snake_case tool name", () => {
    const decision = policy.evaluate(baseInput);
    if (decision.kind !== "promote") return;
    expect(decision.draft.title).toBe("Csv export");
  });

  it("skips when explicitPromote is false even if the artifact is user-facing", () => {
    const decision = policy.evaluate({
      ...baseInput,
      explicitPromote: false,
      isUserFacing: true,
    });
    expect(decision.kind).toBe("skip");
    if (decision.kind !== "skip") return;
    expect(decision.reason).toMatch(/explicitPromote/);
  });

  it("skips when explicitPromote is false and not user-facing", () => {
    const decision = policy.evaluate({
      ...baseInput,
      explicitPromote: false,
      isUserFacing: false,
    });
    expect(decision.kind).toBe("skip");
  });

  it("forwards top-level mime as kind for image/png", () => {
    const decision = policy.evaluate({
      ...baseInput,
      mimeType: "image/png",
    });
    if (decision.kind !== "promote") return;
    expect(decision.draft.kind).toBe("image");
  });

  it("falls back to the full mimeType when no slash is present", () => {
    const decision = policy.evaluate({
      ...baseInput,
      mimeType: "binary",
    });
    if (decision.kind !== "promote") return;
    expect(decision.draft.kind).toBe("binary");
  });

  it("omits optional fields cleanly when not provided", () => {
    const minimalInput: ArtifactPromotionEvaluationInput = {
      ...baseInput,
      conversationId: undefined,
      taskId: undefined,
      toolCallId: undefined,
    };
    const decision = policy.evaluate(minimalInput);
    if (decision.kind !== "promote") return;
    expect(decision.draft.conversationId).toBeUndefined();
    expect(decision.draft.taskId).toBeUndefined();
    expect(decision.draft.provenance.toolCallId).toBeUndefined();
  });
});
