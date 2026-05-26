import { describe, expect, it } from "vitest";
import {
  ArtifactDraftSchema,
  ArtifactProvenanceSchema,
} from "../artifact-draft.js";

const baseRaw = {
  orgId: "org-1",
  employeeId: "emp-1",
  title: "Q2 invoice export",
  kind: "application",
  mimeType: "application/pdf",
  sizeBytes: 12_345,
  sourceTool: "csv_export",
  provenance: {
    agentRunId: "run-1",
    resultRefId: "ref-1",
  },
};

describe("ArtifactDraftSchema", () => {
  it("rejects empty title", () => {
    const parsed = ArtifactDraftSchema.safeParse({ ...baseRaw, title: "" });
    expect(parsed.success).toBe(false);
  });

  it("rejects title over 256 chars", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      title: "x".repeat(257),
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts title at the 256 char bound", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      title: "x".repeat(256),
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects negative sizeBytes", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      sizeBytes: -1,
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts zero sizeBytes (empty file)", () => {
    const parsed = ArtifactDraftSchema.safeParse({ ...baseRaw, sizeBytes: 0 });
    expect(parsed.success).toBe(true);
  });

  it("rejects empty mimeType", () => {
    const parsed = ArtifactDraftSchema.safeParse({ ...baseRaw, mimeType: "" });
    expect(parsed.success).toBe(false);
  });

  it("rejects empty sourceTool", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      sourceTool: "",
    });
    expect(parsed.success).toBe(false);
  });

  it("defaults summary to empty string and status to draft", () => {
    const parsed = ArtifactDraftSchema.parse(baseRaw);
    expect(parsed.summary).toBe("");
    expect(parsed.status).toBe("draft");
  });

  it("rejects unknown status (must match locked artifact-status enum)", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      status: "pending",
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts each locked status literal", () => {
    for (const status of ["draft", "streaming", "complete", "failed"] as const) {
      const parsed = ArtifactDraftSchema.safeParse({ ...baseRaw, status });
      expect(parsed.success).toBe(true);
    }
  });

  it("rejects unknown extra fields (strict)", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      surpriseField: "uh oh",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects summary over 2000 chars", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      summary: "x".repeat(2001),
    });
    expect(parsed.success).toBe(false);
  });

  it("requires resultRefId on provenance", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      provenance: { agentRunId: "run-1" },
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts toolCallId on provenance when present", () => {
    const parsed = ArtifactDraftSchema.safeParse({
      ...baseRaw,
      provenance: {
        agentRunId: "run-1",
        resultRefId: "ref-1",
        toolCallId: "tc-7",
      },
    });
    expect(parsed.success).toBe(true);
  });
});

describe("ArtifactProvenanceSchema", () => {
  it("rejects unknown extra fields (strict)", () => {
    const parsed = ArtifactProvenanceSchema.safeParse({
      agentRunId: "run-1",
      resultRefId: "ref-1",
      bonus: "nope",
    });
    expect(parsed.success).toBe(false);
  });
});
