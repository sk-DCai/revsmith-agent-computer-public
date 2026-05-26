import { describe, expect, it } from "vitest";
import {
  ApprovalCardDescriptorSchema,
  ApprovalCopyCategorySchema,
  ApprovalCopySchema,
  ApprovalDecisionStatusSchema,
  DeleteFileSampleSchema,
  GrantModeSchema,
} from "../approval-card-descriptor.js";

describe("ApprovalCardDescriptorSchema", () => {
  it("accepts a complete fixture", () => {
    const result = ApprovalCardDescriptorSchema.safeParse({
      id: "appr_1",
      interruptId: "int_1",
      title: "Sara wants to delete 24 files in May Invoices.",
      summary: "24 PDFs",
      risk: "high",
      status: "pending",
      category: "file_delete",
      copy: {
        headline: "Sara wants to delete 24 files in May Invoices.",
      },
      suppressAlwaysAllow: true,
      deleteFileSamples: {
        samples: ["IMG_4401.pdf", "download (3).pdf"],
        totalCount: 24,
      },
      createdAt: 1_700_000_000_000,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty title", () => {
    const result = ApprovalCardDescriptorSchema.safeParse({
      id: "x",
      title: "",
      risk: "low",
      status: "pending",
      category: "file_write",
      copy: { headline: "h" },
      createdAt: 0,
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown category", () => {
    const result = ApprovalCardDescriptorSchema.safeParse({
      id: "x",
      title: "t",
      risk: "low",
      status: "pending",
      category: "made_up",
      copy: { headline: "h" },
      createdAt: 0,
    });
    expect(result.success).toBe(false);
  });

  it("DeleteFileSampleSchema bounds samples to 20", () => {
    const ok = DeleteFileSampleSchema.safeParse({
      samples: Array.from({ length: 20 }, (_, i) => `f${i}.pdf`),
      totalCount: 20,
    });
    expect(ok.success).toBe(true);
    const tooMany = DeleteFileSampleSchema.safeParse({
      samples: Array.from({ length: 21 }, (_, i) => `f${i}.pdf`),
      totalCount: 21,
    });
    expect(tooMany.success).toBe(false);
  });

  it("GrantModeSchema accepts none/reuse only", () => {
    expect(GrantModeSchema.safeParse("none").success).toBe(true);
    expect(GrantModeSchema.safeParse("reuse").success).toBe(true);
    expect(GrantModeSchema.safeParse("once").success).toBe(false);
  });

  it("ApprovalDecisionStatusSchema includes UI-only states", () => {
    expect(ApprovalDecisionStatusSchema.safeParse("pending").success).toBe(true);
    expect(ApprovalDecisionStatusSchema.safeParse("resolving").success).toBe(true);
    expect(ApprovalDecisionStatusSchema.safeParse("approved").success).toBe(true);
    expect(ApprovalDecisionStatusSchema.safeParse("denied").success).toBe(true);
    expect(ApprovalDecisionStatusSchema.safeParse("expired").success).toBe(true);
    expect(ApprovalDecisionStatusSchema.safeParse("running").success).toBe(false);
  });

  it("ApprovalCopyCategorySchema covers all engine categories", () => {
    const values = [
      "shell_command",
      "dependency_install",
      "file_delete",
      "file_write",
      "folder_access",
      "saas_write",
      "memory_write",
      "artifact_promote",
      "task_create",
    ];
    for (const v of values) {
      expect(ApprovalCopyCategorySchema.safeParse(v).success).toBe(true);
    }
  });

  it("ApprovalCopySchema rejects empty headline", () => {
    expect(ApprovalCopySchema.safeParse({ headline: "" }).success).toBe(false);
    expect(ApprovalCopySchema.safeParse({ headline: "ok" }).success).toBe(true);
  });
});
