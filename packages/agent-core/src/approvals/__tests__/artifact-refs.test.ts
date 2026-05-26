import { describe, expect, it } from "vitest";
import {
  ARTIFACT_APPROVAL_REFS,
  ArtifactApprovalRefSchema,
} from "../artifact-refs.js";

describe("ArtifactApprovalRefSchema", () => {
  it.each(ARTIFACT_APPROVAL_REFS)("accepts %s", (value) => {
    expect(ArtifactApprovalRefSchema.safeParse(value).success).toBe(true);
  });

  it("rejects unknown values", () => {
    expect(ArtifactApprovalRefSchema.safeParse("artifact.delete").success).toBe(
      false,
    );
    expect(ArtifactApprovalRefSchema.safeParse("fs.write").success).toBe(false);
    expect(ArtifactApprovalRefSchema.safeParse("").success).toBe(false);
  });

  it("exposes the canonical ref list", () => {
    expect(ARTIFACT_APPROVAL_REFS).toEqual([
      "artifact.promote",
      "artifact.export",
      "artifact.share",
      "artifact.edit",
    ]);
  });
});
