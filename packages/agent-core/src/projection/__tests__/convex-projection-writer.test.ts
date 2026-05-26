// `@revsmith/convex` exports `internal` as a recursive Proxy from
// `convex/server` (`anyApi`). Each property access creates a new Proxy
// instance, so direct equality comparison fails. We assert on the recorded
// argument shape instead — the writer dispatches to the correct mutation
// implicitly through the call.
import { describe, expect, it, vi } from "vitest";
import { createConvexProjectionWriter } from "../convex-projection-writer.js";
import type {
  ApprovalOrInterruptInput,
  ArtifactMetadataInput,
  AuditEventInput,
  DeliveryOutboxInput,
  MessageTimelineInput,
  ResultRefMetadataInput,
  TaskOrProjectInput,
} from "../event-mappers/family-inputs.js";
import {
  buildIdempotencyKey,
  type IdempotencyKey,
} from "../projection-writer-port.js";

function idempotencyKey(): IdempotencyKey {
  const built = buildIdempotencyKey({
    agentRunId: "run-1",
    seq: 1,
    itemKind: "task_or_project",
  });
  if (!built) throw new Error("expected idempotency key");
  return built;
}

describe("createConvexProjectionWriter", () => {
  it("routes task_or_project to internal.tasks.internalUpdateProjection with runtimeRequestId set to the idempotency key", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: TaskOrProjectInput = {
      eventType: "run.completed",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      status: "completed",
      durationMs: 50,
    };
    const key = idempotencyKey();
    const result = await writer.writeTaskOrProject(input, key);
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const callArgs = runMutation.mock.calls[0];
    expect(callArgs).toBeDefined();
    expect(callArgs?.[1]).toMatchObject({
      orgId: "org-1",
      taskId: "task-1",
      status: "completed",
      runtimeRequestId: key,
    });
  });

  it("no-ops writeTaskOrProject when input has no taskId", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: TaskOrProjectInput = {
      eventType: "run.started",
      orgId: "org-1",
      employeeId: "emp-1",
      status: "running_active",
    };
    const result = await writer.writeTaskOrProject(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("routes artifact draft creates to internal.artifacts.internalCreatePreview", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: ArtifactMetadataInput = {
      eventType: "artifact.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      artifactId: "art-1",
      status: "draft",
      kind: "markdown",
      summary: "hello",
    };
    const result = await writer.writeArtifactMetadata(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const args = runMutation.mock.calls[0];
    expect(args?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      kind: "markdown",
      summary: "hello",
      identifier: "art-1",
    });
  });

  it("no-ops streaming/complete artifacts (Convex Id<artifacts> not available)", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    for (const status of ["streaming", "complete", "failed"] as const) {
      const input: ArtifactMetadataInput = {
        eventType: "artifact.updated",
        orgId: "org-1",
        employeeId: "emp-1",
        artifactId: "art-1",
        status,
        kind: "markdown",
      };
      const result = await writer.writeArtifactMetadata(input, idempotencyKey());
      expect(result.ok).toBe(true);
    }
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("routes delivery_outbox assistant_message to internal.outbox.internalEnqueue with idempotency requestId", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: DeliveryOutboxInput = {
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "assistant_message",
      markdown: "hello world",
    };
    const key = idempotencyKey();
    const result = await writer.writeDeliveryOutbox(input, key);
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const args = runMutation.mock.calls[0];
    expect(args?.[1]).toMatchObject({
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "assistant_message",
      payload: { markdown: "hello world" },
      requestId: key,
    });
  });

  it("no-ops delivery_outbox approval_card (handled by Convex side already)", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: DeliveryOutboxInput = {
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "approval_card",
      approvalId: "appr-1",
    };
    const result = await writer.writeDeliveryOutbox(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("no-ops writeMessageTimeline because harness payload lacks message body", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: MessageTimelineInput = {
      eventType: "message.created",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      messageId: "msg-1",
      role: "assistant",
      kind: "chat",
    };
    const result = await writer.writeMessageTimeline(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("no-ops writeResultRefMetadata (resultRef rows are created at the runtime layer)", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation });
    const input: ResultRefMetadataInput = {
      eventType: "result-ref.created",
      orgId: "org-1",
      employeeId: "emp-1",
      refId: "ref-1",
      storageKind: "local_state",
    };
    const result = await writer.writeResultRefMetadata(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("routes approval.requested to internal.approvals.internalRequestFromWorkflow", async () => {
    const runMutation = vi.fn().mockResolvedValue("appr-1");
    const writer = createConvexProjectionWriter({ runMutation });
    const input: ApprovalOrInterruptInput = {
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      interruptId: "int-1",
      approvalRef: "shell.write",
      summary: "ok?",
      hookToken: "int-1",
    };
    const result = await writer.writeApprovalOrInterrupt(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const args = runMutation.mock.calls[0];
    expect(args?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      intent: "shell.write",
      hookToken: "int-1",
    });
  });

  it("rejects approval.requested with no hookToken (validation error, no Convex call)", async () => {
    const runMutation = vi.fn();
    const writer = createConvexProjectionWriter({ runMutation });
    const input: ApprovalOrInterruptInput = {
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      interruptId: "int-1",
    };
    const result = await writer.writeApprovalOrInterrupt(input, idempotencyKey());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("no-ops writeAuditEvent (no Convex target for run.* lifecycle today)", async () => {
    const runMutation = vi.fn();
    const writer = createConvexProjectionWriter({ runMutation });
    const input: AuditEventInput = {
      eventType: "run.started",
      orgId: "org-1",
      employeeId: "emp-1",
      agentRunId: "run-1",
      reason: "run started",
    };
    const result = await writer.writeAuditEvent(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("classifies thrown errors into ProjectionError via toProjectionError", async () => {
    const runMutation = vi.fn().mockRejectedValue(
      Object.assign(new Error("validation failed"), { code: "VALIDATION" }),
    );
    const writer = createConvexProjectionWriter({ runMutation });
    const input: TaskOrProjectInput = {
      eventType: "run.completed",
      orgId: "org-1",
      employeeId: "emp-1",
      taskId: "task-1",
      status: "completed",
    };
    const result = await writer.writeTaskOrProject(input, idempotencyKey());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });
});
