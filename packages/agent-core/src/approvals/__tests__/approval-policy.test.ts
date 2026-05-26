import { describe, expect, it } from "vitest";
import { createApprovalPolicy } from "../approval-policy.js";
import { GrantIdSchema } from "../grant-port.js";
import { createInMemoryApprovalAuditPort } from "../in-memory-audit-port.js";
import { createInMemoryGrantPort } from "../in-memory-grant-port.js";
import { createInMemoryWorkflowHookPort } from "../in-memory-workflow-hook-port.js";
import { createWorkflowHookBridge } from "../workflow-hook-bridge.js";

const ORG = "org_1";
const EMP = "emp_1";

function setup() {
  const grantPort = createInMemoryGrantPort();
  const hookPort = createInMemoryWorkflowHookPort();
  const bridge = createWorkflowHookBridge({ port: hookPort });
  const auditPort = createInMemoryApprovalAuditPort();
  let seq = 0;
  const engine = createApprovalPolicy({
    grantPort,
    hookBridge: bridge,
    auditPort,
    interruptIdFor: () => {
      seq += 1;
      return `int_${seq}`;
    },
  });
  return { grantPort, hookPort, bridge, auditPort, engine };
}

describe("createApprovalPolicy", () => {
  it("allows when approvalRef is none", async () => {
    const { engine } = setup();
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "ls",
      actionType: "ls",
      approvalRef: "none",
      intent: "list",
      validatedArgs: { path: "/work" },
    });
    expect(out.kind).toBe("allow");
    expect(out.reasonCode).toBe("approval_ref_none");
  });

  it("denies on unknown approvalRef", async () => {
    const { engine } = setup();
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "x",
      actionType: "x",
      // bogus
      approvalRef: "made.up" as never,
      intent: "x",
      validatedArgs: {},
    });
    expect(out.kind).toBe("deny");
  });

  it("returns connection_required when missingConnection is supplied", async () => {
    const { engine } = setup();
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "composio_send",
      actionType: "composio.call",
      approvalRef: "composio.call",
      intent: "send email",
      validatedArgs: { intent: "send" },
      missingConnection: {
        appSlug: "gmail",
        requiredScopes: ["mail.send"],
      },
    });
    expect(out.kind).toBe("connection_required");
    if (out.kind === "connection_required") {
      expect(out.appSlug).toBe("gmail");
      expect(out.requiredScopes).toEqual(["mail.send"]);
    }
  });

  it("allows when a matching grant exists for a non-forced category", async () => {
    const { engine, grantPort } = setup();
    grantPort.seedGrant({
      grantId: GrantIdSchema.parse("g_write"),
      orgId: ORG,
      employeeId: EMP,
      scope: "local_file.write",
      grantedAt: 1,
      category: "file_write",
      groupingKey: "folder:/work",
    });
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "write_file",
      actionType: "local_file.write",
      approvalRef: "fs.write",
      intent: "edit invoices",
      validatedArgs: { folder: "/work" },
    });
    expect(out.kind).toBe("allow");
    if (out.kind === "allow") {
      expect(out.grantId).toBe(GrantIdSchema.parse("g_write"));
    }
  });

  it("ignores grants for delete (forceAlwaysInterrupt)", async () => {
    const { engine, grantPort, hookPort } = setup();
    grantPort.seedGrant({
      grantId: GrantIdSchema.parse("g_del"),
      orgId: ORG,
      employeeId: EMP,
      scope: "local_file.delete",
      grantedAt: 1,
      category: "file_delete",
    });
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "delete",
      actionType: "local_file.delete",
      approvalRef: "fs.write",
      intent: "delete invoices",
      validatedArgs: { paths: ["/a", "/b"] },
      folder: "/work",
      fileCount: 2,
    });
    expect(out.kind).toBe("interrupt");
    if (out.kind === "interrupt") {
      expect(out.payload.category).toBe("file_delete");
      expect(out.payload.copyHeadline).toContain("delete");
    }
    expect(hookPort.creates().length).toBe(1);
  });

  it("raises an interrupt with redacted display args when no grant matches", async () => {
    const { engine, hookPort } = setup();
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "write_file",
      actionType: "local_file.write",
      approvalRef: "fs.write",
      intent: "edit invoices",
      validatedArgs: { folder: "/work", apiKey: "secret-bearer" },
      folder: "/work",
      fileCount: 12,
      employeeName: "Sara",
      fileKind: "invoice",
    });
    expect(out.kind).toBe("interrupt");
    if (out.kind === "interrupt") {
      expect(out.payload.copyHeadline).toBe(
        "Sara wants to edit 12 invoice files in /work.",
      );
      expect(out.payload.displayArgs).toEqual({
        folder: "/work",
        apiKey: "<redacted>",
      });
    }
    expect(hookPort.creates().length).toBe(1);
  });

  it("records requested audit rows for auditable interrupts", async () => {
    const grantPort = createInMemoryGrantPort();
    const hookPort = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port: hookPort });
    const auditPort = createInMemoryApprovalAuditPort();
    const engine = createApprovalPolicy({
      grantPort,
      hookBridge: bridge,
      auditPort,
      interruptIdFor: () => "int_audit_requested",
    });

    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      conversationId: "conv_1",
      toolName: "delete",
      actionType: "local_file.delete",
      approvalRef: "fs.write",
      intent: "delete invoices",
      validatedArgs: { paths: ["/work/a.pdf"] },
      folder: "/work",
      fileCount: 1,
    });

    expect(out.kind).toBe("interrupt");
    expect(auditPort.events()).toMatchObject([
      {
        eventType: "approval.requested",
        orgId: ORG,
        employeeId: EMP,
        conversationId: "conv_1",
        interruptId: "int_audit_requested",
        category: "file_delete",
        riskLevel: "high",
      },
    ]);
  });

  it("egress shell is HIGH and always interrupts even with grant", async () => {
    const { engine, grantPort } = setup();
    grantPort.seedGrant({
      grantId: GrantIdSchema.parse("g_shell"),
      orgId: ORG,
      employeeId: EMP,
      scope: "local_shell.run",
      grantedAt: 1,
      category: "shell_command",
      commandFamily: "curl",
      groupingKey: "command_family:curl",
    });
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "bash",
      actionType: "local_shell.run",
      approvalRef: "shell.exec",
      intent: "fetch data",
      validatedArgs: { command: "curl http://x", network: "egress" },
      folder: "/work",
      reason: "fetch",
    });
    expect(out.kind).toBe("interrupt");
    if (out.kind === "interrupt") {
      expect(out.riskLevel).toBe("high");
      expect(out.reasonCode).toBe("shell_egress_required");
    }
  });

  it("propagates create-validation errors as deny", async () => {
    // Use a hookBridge that always returns a validation_error by sending
    // an obviously malformed payload through a stubbed bridge.
    const grantPort = createInMemoryGrantPort();
    const stubBridge = {
      hookFor: () => {
        throw new Error("not used in this test");
      },
      create: async () => {
        return {
          ok: false as const,
          error: {
            kind: "validation_error" as const,
            message: "synthetic_validation",
          },
        };
      },
    };
    const engine = createApprovalPolicy({
      grantPort,
      hookBridge: stubBridge,
      auditPort: createInMemoryApprovalAuditPort(),
      interruptIdFor: () => "int_x",
    });
    const out = await engine.evaluate({
      orgId: ORG,
      employeeId: EMP,
      toolName: "write_file",
      actionType: "local_file.write",
      approvalRef: "fs.write",
      intent: "edit",
      validatedArgs: { folder: "/work" },
      folder: "/work",
      fileCount: 1,
    });
    expect(out.kind).toBe("deny");
    if (out.kind === "deny") {
      expect(out.reason).toMatch(/^bridge_validation_error:/);
    }
  });
});
