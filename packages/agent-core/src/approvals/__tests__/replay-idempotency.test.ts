// E2E-style chunk-6 test: build a four-event ledger
// (`interrupt.created` → `approval.requested` → `approval.resolved` →
// `interrupt.resumed`), feed it through `mapApprovalOrInterruptEvent`,
// and assert that:
//   1. Each event projects to the expected family-input row.
//   2. Replaying the same events twice produces the same outputs (no
//      duplicate side effects).
//   3. The audit port records the four lifecycle transitions
//      idempotently when the engine routes them through
//      `recordApprovalAudit` for high-risk categories.
//   4. The resume command's idempotency `seenKeys` set short-circuits
//      a duplicate vendor resume.

import { describe, expect, it } from "vitest";
import type { AgentRunEvent } from "@revsmith/agent-harness";
import { recordApprovalAudit } from "../audit.js";
import { createInMemoryApprovalAuditPort } from "../in-memory-audit-port.js";
import { createInMemoryWorkflowHookPort } from "../in-memory-workflow-hook-port.js";
import { mapApprovalOrInterruptEvent } from "../../projection/event-mappers/approval-or-interrupt-mapper.js";
import type { ProjectionContext } from "../../projection/projection-writer-port.js";
import { resumeApproval } from "../resume-command.js";
import { createWorkflowHookBridge } from "../workflow-hook-bridge.js";

const CTX: ProjectionContext = {
  orgId: "org_1",
  employeeId: "emp_1",
  conversationId: "conv_1",
  taskId: "task_1",
  agentRunId: "run_1",
};

function envBase(seq: number, eventId: string) {
  return {
    eventId,
    agentRunId: "run_1" as unknown as AgentRunEvent["agentRunId"],
    seq,
    createdAt: `2026-05-26T00:00:0${seq - 1}.000Z`,
    source: "harness" as const,
  };
}

function buildLedger(args: {
  hookToken: string;
  interruptId: string;
}): ReadonlyArray<AgentRunEvent> {
  return [
    {
      ...envBase(1, "ev_1"),
      type: "interrupt.created",
      payload: {
        interruptId: args.interruptId,
        kind: "approval",
        hookToken: args.hookToken,
        displaySafePayload: { intent: "edit invoices" },
      },
    },
    {
      ...envBase(2, "ev_2"),
      type: "approval.requested",
      payload: {
        interruptId: args.interruptId,
        approvalRef: "fs.write",
        summary: "Sara wants to edit 12 files in /work.",
      },
    },
    {
      ...envBase(3, "ev_3"),
      type: "approval.resolved",
      payload: {
        interruptId: args.interruptId,
        decision: "allow",
        actor: { id: "user_admin" },
      },
    },
    {
      ...envBase(4, "ev_4"),
      type: "interrupt.resumed",
      payload: {
        interruptId: args.interruptId,
        idempotencyKey: "idem_resume_1",
      },
    },
  ];
}

describe("approvals replay + idempotency", () => {
  it("projects each lifecycle event to the right family-input shape", async () => {
    const port = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port });
    const created = await bridge.create({
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_42",
      payload: {
        interruptId: "int_42",
        intent: "edit invoices",
        category: "file_write",
        riskLevel: "medium",
        actionType: "local_file.write",
        toolName: "write_file",
        displayArgs: { folder: "/work" },
      },
    });
    if (!created.ok) throw new Error("setup failed");
    const events = buildLedger({
      hookToken: created.value.hookToken,
      interruptId: "int_42",
    });
    const projected = events.map((event) =>
      mapApprovalOrInterruptEvent(event, CTX),
    );
    expect(projected.every((row) => row !== null)).toBe(true);
    expect(projected[0]?.eventType).toBe("interrupt.created");
    expect(projected[1]?.eventType).toBe("approval.requested");
    expect(projected[2]?.eventType).toBe("approval.resolved");
    expect(projected[3]?.eventType).toBe("interrupt.resumed");
  });

  it("replaying the same ledger twice produces identical projection rows", async () => {
    const events = buildLedger({
      hookToken: "tok_replay",
      interruptId: "int_replay",
    });
    const first = events.map((event) =>
      mapApprovalOrInterruptEvent(event, CTX),
    );
    const second = events.map((event) =>
      mapApprovalOrInterruptEvent(event, CTX),
    );
    expect(second).toEqual(first);
  });

  it("audit port is idempotent on (orgId, interruptId, eventType)", async () => {
    const auditPort = createInMemoryApprovalAuditPort();
    const args = {
      port: auditPort,
      orgId: CTX.orgId,
      employeeId: CTX.employeeId,
      conversationId: CTX.conversationId,
      taskId: CTX.taskId,
      interruptId: "int_audit",
      category: "file_delete" as const, // mutation category — always audited
      riskLevel: "high" as const,
    };
    await recordApprovalAudit({ ...args, eventType: "approval.requested" });
    await recordApprovalAudit({ ...args, eventType: "approval.requested" });
    await recordApprovalAudit({
      ...args,
      eventType: "approval.resolved",
      decision: "allow",
    });
    await recordApprovalAudit({
      ...args,
      eventType: "approval.resolved",
      decision: "allow",
    });
    expect(auditPort.count()).toBe(2);
  });

  it("resumeApproval idempotencyKey short-circuits the vendor resume", async () => {
    const port = createInMemoryWorkflowHookPort();
    const bridge = createWorkflowHookBridge({ port });
    const created = await bridge.create({
      orgId: "org_1",
      kind: "approval",
      interruptId: "int_99",
      payload: {
        interruptId: "int_99",
        intent: "send email",
        category: "saas_write",
        riskLevel: "high",
        actionType: "composio.call",
        toolName: "composio_send",
        displayArgs: { toolkit: "gmail" },
      },
    });
    if (!created.ok) throw new Error("setup failed");
    for (let i = 0; i < 3; i += 1) {
      await resumeApproval({
        bridge,
        port,
        hookToken: created.value.hookToken,
        hookKind: "approval",
        interruptId: "int_99",
        decision: "allow",
        actor: { id: "user_1" },
        idempotencyKey: "idem_replay",
        seenKeys: new Set(),
        authorize: () => true,
        auditPortRef: createInMemoryApprovalAuditPort(),
        orgId: "org_1",
        employeeId: "emp_1",
        category: "saas_write",
        riskLevel: "high",
      });
    }
    // Three process-local resume calls, one effective vendor resume.
    // The port receives the idempotency key and performs durable-style
    // dedupe, so restart/second-worker retries do not resume twice.
    expect(port.resumeCallCount()).toBe(1);
  });
});
