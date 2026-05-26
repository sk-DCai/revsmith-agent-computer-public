import { describe, expect, it } from "vitest";
import { recordApprovalAudit, shouldAudit } from "../audit.js";
import { createInMemoryApprovalAuditPort } from "../in-memory-audit-port.js";

describe("shouldAudit", () => {
  it("audits high+critical even for non-mutation categories", () => {
    expect(shouldAudit("folder_access", "high")).toBe(true);
    expect(shouldAudit("folder_access", "critical")).toBe(true);
  });

  it("skips low/medium for non-mutation categories", () => {
    expect(shouldAudit("folder_access", "low")).toBe(false);
    expect(shouldAudit("folder_access", "medium")).toBe(false);
    expect(shouldAudit("task_create", "low")).toBe(false);
  });

  it("audits mutation categories at any risk", () => {
    expect(shouldAudit("file_write", "low")).toBe(true);
    expect(shouldAudit("file_delete", "low")).toBe(true);
    expect(shouldAudit("shell_command", "low")).toBe(true);
    expect(shouldAudit("memory_write", "medium")).toBe(true);
    expect(shouldAudit("artifact_promote", "medium")).toBe(true);
    expect(shouldAudit("saas_write", "medium")).toBe(true);
  });
});

describe("recordApprovalAudit", () => {
  const baseArgs = {
    orgId: "org_1",
    employeeId: "emp_1",
    interruptId: "int_1",
    category: "file_delete" as const,
    riskLevel: "high" as const,
    eventType: "approval.requested" as const,
  };

  it("records when shouldAudit is true", async () => {
    const port = createInMemoryApprovalAuditPort();
    const out = await recordApprovalAudit({ ...baseArgs, port });
    expect(out.recorded).toBe(true);
    expect(port.count()).toBe(1);
  });

  it("skips when shouldAudit is false", async () => {
    const port = createInMemoryApprovalAuditPort();
    const out = await recordApprovalAudit({
      ...baseArgs,
      port,
      category: "task_create",
      riskLevel: "low",
    });
    expect(out.recorded).toBe(false);
    expect(port.count()).toBe(0);
  });

  it("idempotent on (orgId, interruptId, eventType)", async () => {
    const port = createInMemoryApprovalAuditPort();
    await recordApprovalAudit({ ...baseArgs, port });
    await recordApprovalAudit({ ...baseArgs, port });
    expect(port.count()).toBe(1);
  });

  it("records distinct event types for the same interrupt", async () => {
    const port = createInMemoryApprovalAuditPort();
    await recordApprovalAudit({
      ...baseArgs,
      port,
      eventType: "approval.requested",
    });
    await recordApprovalAudit({
      ...baseArgs,
      port,
      eventType: "approval.resolved",
      decision: "allow",
    });
    expect(port.count()).toBe(2);
  });
});
