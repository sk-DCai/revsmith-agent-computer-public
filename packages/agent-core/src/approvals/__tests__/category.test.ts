import { describe, expect, it } from "vitest";
import {
  ApprovalCategorySchema,
  GRANTABLE_CATEGORIES,
  MUTATION_CATEGORIES,
  isGrantable,
} from "../category.js";
import { compareRisk, isHighRisk, RiskLevelSchema } from "../risk-level.js";

describe("ApprovalCategorySchema", () => {
  it("accepts the nine categories from Phase 09 DP-09-f", () => {
    const expected = [
      "file_write",
      "file_delete",
      "folder_access",
      "shell_command",
      "dependency_install",
      "saas_write",
      "memory_write",
      "artifact_promote",
      "task_create",
    ];
    for (const c of expected) {
      expect(ApprovalCategorySchema.safeParse(c).success).toBe(true);
    }
  });

  it("rejects unknown categories", () => {
    expect(ApprovalCategorySchema.safeParse("foo").success).toBe(false);
  });

  it("isGrantable narrows to the six Convex grant categories", () => {
    expect(isGrantable("file_write")).toBe(true);
    expect(isGrantable("memory_write")).toBe(false);
    expect(isGrantable("task_create")).toBe(false);
  });

  it("MUTATION_CATEGORIES excludes folder_access and task_create", () => {
    expect(MUTATION_CATEGORIES.has("folder_access")).toBe(false);
    expect(MUTATION_CATEGORIES.has("task_create")).toBe(false);
    expect(MUTATION_CATEGORIES.has("file_delete")).toBe(true);
    expect(MUTATION_CATEGORIES.has("memory_write")).toBe(true);
  });

  it("GRANTABLE_CATEGORIES has exactly 6 entries", () => {
    expect(GRANTABLE_CATEGORIES.size).toBe(6);
  });
});

describe("RiskLevel helpers", () => {
  it("orders low<medium<high<critical", () => {
    expect(compareRisk("low", "medium")).toBeLessThan(0);
    expect(compareRisk("high", "critical")).toBeLessThan(0);
    expect(compareRisk("critical", "low")).toBeGreaterThan(0);
    expect(compareRisk("medium", "medium")).toBe(0);
  });

  it("isHighRisk for high and critical", () => {
    expect(isHighRisk("low")).toBe(false);
    expect(isHighRisk("medium")).toBe(false);
    expect(isHighRisk("high")).toBe(true);
    expect(isHighRisk("critical")).toBe(true);
  });

  it("RiskLevelSchema enforces the closed enum", () => {
    expect(RiskLevelSchema.safeParse("low").success).toBe(true);
    expect(RiskLevelSchema.safeParse("info").success).toBe(false);
  });
});
