import { describe, expect, it } from "vitest";
import { GrantIdSchema } from "../grant-port.js";
import { matchGrant } from "../grant-matcher.js";
import { createInMemoryGrantPort } from "../in-memory-grant-port.js";

const ORG = "org_1";
const EMP = "emp_1";

describe("matchGrant", () => {
  it("returns null when no grant matches", async () => {
    const port = createInMemoryGrantPort();
    const result = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "shell_run",
      actionType: "shell.exec",
      validatedArgs: {},
    });
    expect(result).toBeNull();
  });

  it("matches by reuse key (category + groupingKey) without scope match", async () => {
    const port = createInMemoryGrantPort();
    port.seedGrant({
      grantId: GrantIdSchema.parse("g1"),
      orgId: ORG,
      employeeId: EMP,
      scope: "shell.exec",
      grantedAt: 100,
      category: "shell_command",
      commandFamily: "python",
      groupingKey: "command_family:python",
    });

    const result = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "bash",
      actionType: "different.scope", // does NOT match scope
      validatedArgs: { command: "python -m foo" },
      reuseKey: {
        category: "shell_command",
        commandFamily: "python",
        groupingKey: "command_family:python",
      },
    });
    expect(result?.grantId).toBe(GrantIdSchema.parse("g1"));
  });

  it("falls back to bare scope match when reuse key is absent", async () => {
    const port = createInMemoryGrantPort();
    port.seedGrant({
      grantId: GrantIdSchema.parse("g_scope"),
      orgId: ORG,
      employeeId: EMP,
      scope: "send_email",
      grantedAt: 1,
    });
    const result = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "send_email",
      actionType: "send_email",
      validatedArgs: {},
    });
    expect(result?.grantId).toBe(GrantIdSchema.parse("g_scope"));
    expect(result?.specificity).toBe("scope");
  });

  it("ranks task > plan > tool > scope", async () => {
    const port = createInMemoryGrantPort();
    port.seedGrant({
      grantId: GrantIdSchema.parse("by_scope"),
      orgId: ORG,
      employeeId: EMP,
      scope: "deploy",
      grantedAt: 1,
    });
    port.seedGrant({
      grantId: GrantIdSchema.parse("by_tool"),
      orgId: ORG,
      employeeId: EMP,
      scope: "deploy",
      linkedToolNames: ["deploy"],
      grantedAt: 1,
    });
    port.seedGrant({
      grantId: GrantIdSchema.parse("by_plan"),
      orgId: ORG,
      employeeId: EMP,
      scope: "deploy",
      linkedPlanId: "plan_a",
      grantedAt: 1,
    });
    port.seedGrant({
      grantId: GrantIdSchema.parse("by_task"),
      orgId: ORG,
      employeeId: EMP,
      scope: "deploy",
      linkedTaskIds: ["task_a"],
      grantedAt: 1,
    });

    const taskHit = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "deploy",
      actionType: "deploy",
      validatedArgs: {},
      taskId: "task_a",
      planId: "plan_a",
    });
    expect(taskHit?.specificity).toBe("task");

    const planHit = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "deploy",
      actionType: "deploy",
      validatedArgs: {},
      planId: "plan_a",
    });
    expect(planHit?.specificity).toBe("plan");

    const toolHit = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "deploy",
      actionType: "deploy",
      validatedArgs: {},
    });
    expect(toolHit?.specificity).toBe("tool");
  });

  it("excludes expired grants", async () => {
    const port = createInMemoryGrantPort(() => 1_000);
    port.seedGrant({
      grantId: GrantIdSchema.parse("expired"),
      orgId: ORG,
      employeeId: EMP,
      scope: "x",
      grantedAt: 100,
      expiresAt: 500,
    });
    const result = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "x",
      actionType: "x",
      validatedArgs: {},
    });
    expect(result).toBeNull();
  });

  it("excludes wrong-org grants", async () => {
    const port = createInMemoryGrantPort();
    port.seedGrant({
      grantId: GrantIdSchema.parse("other_org"),
      orgId: "org_other",
      employeeId: EMP,
      scope: "x",
      grantedAt: 1,
    });
    const result = await matchGrant(port, {
      orgId: ORG,
      employeeId: EMP,
      toolName: "x",
      actionType: "x",
      validatedArgs: {},
    });
    expect(result).toBeNull();
  });
});

describe("InMemoryGrantPort writeForApproval", () => {
  it("is idempotent on the same approvalId", async () => {
    const port = createInMemoryGrantPort();
    const approvalId = "appr_1" as Parameters<typeof port.writeForApproval>[0];
    port.setApprovalApproved(approvalId, {
      orgId: ORG,
      employeeId: EMP,
      actionType: "deploy",
    });
    const a = await port.writeForApproval(approvalId);
    const b = await port.writeForApproval(approvalId);
    expect(a).toBe(b);
    expect(port.listGrants().length).toBe(1);
  });

  it("returns null when the source approval is not approved", async () => {
    const port = createInMemoryGrantPort();
    const approvalId = "appr_2" as Parameters<typeof port.writeForApproval>[0];
    const result = await port.writeForApproval(approvalId);
    expect(result).toBeNull();
  });
});
