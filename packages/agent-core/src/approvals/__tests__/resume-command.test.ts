import { describe, expect, it } from "vitest";
import { ApprovalIdSchema } from "../grant-port.js";
import { createInMemoryGrantPort } from "../in-memory-grant-port.js";
import { createInMemoryWorkflowHookPort } from "../in-memory-workflow-hook-port.js";
import { resumeApproval } from "../resume-command.js";
import { createWorkflowHookBridge } from "../workflow-hook-bridge.js";

async function buildSetup() {
  const port = createInMemoryWorkflowHookPort();
  const bridge = createWorkflowHookBridge({ port });
  const created = await bridge.create({
    orgId: "org_1",
    kind: "approval",
    interruptId: "int_1",
    payload: {
      interruptId: "int_1",
      intent: "edit invoices",
      category: "file_write",
      riskLevel: "medium",
      actionType: "local_file.write",
      toolName: "write_file",
      displayArgs: { folder: "/work" },
    },
  });
  if (!created.ok) throw new Error("setup_failed");
  return {
    port,
    bridge,
    hookToken: created.value.hookToken,
  };
}

describe("resumeApproval", () => {
  it("resumes a workflow hook on allow", async () => {
    const setup = await buildSetup();
    const seenKeys = new Set<string>();
    const result = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "allow",
      actor: { id: "user_1" },
      idempotencyKey: "idem_1",
      seenKeys,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.resumed).toBe(true);
      expect(result.value.decision).toBe("allow");
    }
    expect(setup.port.resumeCallCount()).toBe(1);
  });

  it("is idempotent on repeat with same idempotencyKey", async () => {
    const setup = await buildSetup();
    const seenKeys = new Set<string>();
    const a = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "allow",
      actor: { id: "user_1" },
      idempotencyKey: "idem_dup",
      seenKeys,
    });
    const b = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "allow",
      actor: { id: "user_1" },
      idempotencyKey: "idem_dup",
      seenKeys,
    });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok) expect(a.value.resumed).toBe(true);
    if (b.ok) expect(b.value.resumed).toBe(false);
    expect(setup.port.resumeCallCount()).toBe(1);
  });

  it("returns edit without calling vendor resume", async () => {
    const setup = await buildSetup();
    const result = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "edit",
      actor: { id: "user_1" },
      idempotencyKey: "idem_edit",
      editedArgs: { folder: "/work2" },
      seenKeys: new Set(),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.resumed).toBe(false);
      expect(result.value.decision).toBe("edit");
    }
    expect(setup.port.resumeCallCount()).toBe(0);
  });

  it("rejects unauthorized actors", async () => {
    const setup = await buildSetup();
    const result = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "allow",
      actor: { id: "user_low_priv" },
      idempotencyKey: "idem_unauth",
      seenKeys: new Set(),
      authorize: (a) => a.id === "user_admin",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("unauthorized");
    }
    expect(setup.port.resumeCallCount()).toBe(0);
  });

  it("writes a reusable grant when decision=allow + grantMode=reuse", async () => {
    const setup = await buildSetup();
    const grantPort = createInMemoryGrantPort();
    const approvalId = ApprovalIdSchema.parse("appr_1");
    grantPort.setApprovalApproved(approvalId, {
      orgId: "org_1",
      employeeId: "emp_1",
      actionType: "local_file.write",
    });

    const result = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      approvalId,
      decision: "allow",
      grantMode: "reuse",
      actor: { id: "user_1" },
      idempotencyKey: "idem_grant",
      seenKeys: new Set(),
      grantPortRef: grantPort,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.grantId).toBeDefined();
    }
    expect(grantPort.listGrants().length).toBe(1);
  });

  it("does not write a grant on deny", async () => {
    const setup = await buildSetup();
    const grantPort = createInMemoryGrantPort();
    const approvalId = ApprovalIdSchema.parse("appr_2");
    grantPort.setApprovalApproved(approvalId, {
      orgId: "org_1",
      employeeId: "emp_1",
      actionType: "local_file.write",
    });
    await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      approvalId,
      decision: "deny",
      grantMode: "reuse",
      actor: { id: "user_1" },
      idempotencyKey: "idem_deny",
      seenKeys: new Set(),
      grantPortRef: grantPort,
    });
    expect(grantPort.listGrants().length).toBe(0);
  });

  it("validates the actor schema", async () => {
    const setup = await buildSetup();
    const result = await resumeApproval({
      bridge: setup.bridge,
      port: setup.port,
      hookToken: setup.hookToken,
      hookKind: "approval",
      interruptId: "int_1",
      decision: "allow",
      // empty id should fail the actor schema
      actor: { id: "" },
      idempotencyKey: "idem_bad_actor",
      seenKeys: new Set(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation_error");
    }
  });
});
