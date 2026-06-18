// W0-deps: agent-core no longer imports `@revsmith/convex`. The writer takes the
// `internal.*` mutation refs as injected opaque values, so these tests pass
// string sentinels in place of the generated refs. We assert on the recorded
// argument shape forwarded to `runMutation` (not ref identity) — the writer
// dispatches to the correct mutation implicitly through the call.
import { describe, expect, it, vi } from "vitest";
import {
  createConvexProjectionWriter,
  type ProjectionMutationRefs,
} from "../convex-projection-writer.js";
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

// W0-deps: the writer no longer imports `@revsmith/convex`; it takes the
// `internal.*` mutation refs as injected opaque values. We pass distinct string
// sentinels in place of the generated refs. The assertions below only inspect
// the args the writer forwards to `runMutation`, never the ref identity.
const REFS: ProjectionMutationRefs = {
  messagesInternalPersistBatch: "ref:messages.internalPersistBatch",
  tasksInternalCreateForAgent: "ref:tasks.internalCreateForAgent",
  tasksInternalUpdateProjection: "ref:tasks.internalUpdateProjection",
  artifactsInternalCreatePreview: "ref:artifacts.internalCreatePreview",
  approvalsInternalRequestFromWorkflow:
    "ref:approvals.internalRequestFromWorkflow",
  approvalsBeginGatedToolRequestFromAgent:
    "ref:approvals.beginGatedToolRequestFromAgent",
  outboxInternalEnqueue: "ref:outbox.internalEnqueue",
  memoryInternalCreate: "ref:memory.internalCreate",
  memoryInternalUpdate: "ref:memory.internalUpdate",
  memoryInternalSupersede: "ref:memory.internalSupersede",
  memoryInternalPin: "ref:memory.internalPin",
  memoryInternalUnpin: "ref:memory.internalUnpin",
  memoryInternalRemove: "ref:memory.internalRemove",
};

describe("createConvexProjectionWriter", () => {
  it("routes task_or_project to internal.tasks.internalUpdateProjection with runtimeRequestId set to the idempotency key", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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

  it("routes direct promoted task drafts to internal.tasks.internalCreateForAgent", async () => {
    const runMutation = vi.fn().mockResolvedValue("task-1");
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const key = idempotencyKey();
    const result = await writer.writeTaskOrProject(
      {
        orgId: "org-1",
        employeeId: "emp-1",
        conversationId: "conv-1",
        title: "Follow up",
        description: "Call the customer",
        status: "running_active",
        priority: "normal",
        sourceAgentRunId: "run-1",
        triggerType: "user_explicit",
        promotionReasons: ["user_explicit"],
      },
      key,
    );
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    expect(runMutation.mock.calls[0]?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      agentRunId: "run-1",
      triggerType: "user_explicit",
      promotionReasons: ["user_explicit"],
      title: "Follow up",
      description: "Call the customer",
      priority: "normal",
      runtimeRequestId: key,
      promotionMetadata: {
        sourceAgentRunId: "run-1",
      },
    });
  });

  it("routes artifact draft creates to internal.artifacts.internalCreatePreview", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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

  it("rejects streaming/complete artifacts when Convex Id<artifacts> is unavailable", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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
      expect(result.ok).toBe(false);
    }
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("routes direct artifact drafts to internal.artifacts.internalCreatePreview", async () => {
    const runMutation = vi.fn().mockResolvedValue("artifact-1");
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const result = await writer.writeArtifactMetadata(
      {
        orgId: "org-1",
        employeeId: "emp-1",
        conversationId: "conv-1",
        taskId: "task-1",
        title: "Report",
        summary: "summary",
        kind: "markdown",
        mimeType: "text/markdown",
        sizeBytes: 42,
        status: "draft",
        sourceTool: "write_file",
        provenance: {
          agentRunId: "run-1",
          resultRefId: "ref-1",
          toolCallId: "tool-1",
        },
      },
      idempotencyKey(),
    );
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    expect(runMutation.mock.calls[0]?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      taskId: "task-1",
      title: "Report",
      identifier: "ref-1",
      kind: "markdown",
      mediaType: "text/markdown",
      size: 42,
      metadata: {
        sourceTool: "write_file",
        resultRefId: "ref-1",
        toolCallId: "tool-1",
      },
    });
  });

  it("routes delivery_outbox assistant_message to internal.outbox.internalEnqueue with idempotency requestId", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: DeliveryOutboxInput = {
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "assistant_message",
      markdown: "hello world",
      target: {
        channelBindingId: "binding-1",
        senderId: "sender-1",
        format: "markdown",
        replyToMessageId: "thread-1",
      },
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
      payload: {
        markdown: "hello world",
        target: {
          channelBindingId: "binding-1",
          senderId: "sender-1",
          format: "markdown",
          replyToMessageId: "thread-1",
        },
      },
      requestId: key,
    });
  });

  it("routes delivery_outbox approval_card to internal.outbox.internalEnqueue", async () => {
    const runMutation = vi.fn().mockResolvedValue({ id: "outbox-1", deduped: false });
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: DeliveryOutboxInput = {
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "approval_card",
      approvalId: "appr-1",
      actionToken: "tok-1",
      intent: "send_email",
      riskLevel: "high",
    };
    const result = await writer.writeDeliveryOutbox(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    expect(runMutation.mock.calls[0]?.[1]).toMatchObject({
      orgId: "org-1",
      conversationId: "conv-1",
      kind: "approval_card",
      payload: {
        approvalId: "appr-1",
        actionToken: "tok-1",
        intent: "send_email",
        riskLevel: "high",
      },
    });
  });

  it("routes a gated approval.requested (toolName present) to beginGatedToolRequestFromAgent", async () => {
    const runMutation = vi.fn().mockResolvedValue({
      state: "requires_approval",
      idempotencyKey: "idem-1",
      approvalId: "appr-1",
      hookToken: "hook-1",
    });
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: ApprovalOrInterruptInput = {
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      interruptId: "tc-1",
      approvalRef: "fs.write",
      riskLevel: "high",
      displayArgs: '{"path":"/workspace/x.md"}',
      summary: "Write /workspace/x.md",
      hookToken: "hook-1",
      toolName: "write_file",
      actionType: "write_file",
      argsHash: "idem-1",
      idempotencyKey: "idem-1",
    };
    const result = await writer.writeApprovalOrInterrupt(input, idempotencyKey());
    expect(result.ok).toBe(true);
    // Routed to the gated wrapper, NOT internalRequestFromWorkflow.
    expect(runMutation.mock.calls[0]?.[0]).toBe(
      "ref:approvals.beginGatedToolRequestFromAgent",
    );
    expect(runMutation.mock.calls[0]?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      toolName: "write_file",
      intent: "fs.write",
      riskLevel: "high",
      idempotencyKey: "idem-1",
      hookToken: "hook-1",
    });
  });

  it("falls back to internalRequestFromWorkflow when the gated ref is absent", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    // Refs WITHOUT the gated wrapper (the cloud path).
    const refsNoGated = {
      ...REFS,
      approvalsBeginGatedToolRequestFromAgent: undefined,
    };
    const writer = createConvexProjectionWriter({
      runMutation,
      mutationRefs: refsNoGated,
    });
    const input: ApprovalOrInterruptInput = {
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      interruptId: "tc-1",
      approvalRef: "fs.write",
      riskLevel: "high",
      displayArgs: "x",
      summary: "x",
      hookToken: "hook-1",
      toolName: "write_file",
    };
    const result = await writer.writeApprovalOrInterrupt(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation.mock.calls[0]?.[0]).toBe(
      "ref:approvals.internalRequestFromWorkflow",
    );
  });

  it("rejects writeMessageTimeline because harness payload lacks message body", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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
    expect(result.ok).toBe(false);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("rejects writeResultRefMetadata when the event lacks complete metadata", async () => {
    const runMutation = vi.fn().mockResolvedValue(null);
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: ResultRefMetadataInput = {
      eventType: "result-ref.created",
      orgId: "org-1",
      employeeId: "emp-1",
      refId: "ref-1",
      storageKind: "local_state",
    };
    const result = await writer.writeResultRefMetadata(input, idempotencyKey());
    expect(result.ok).toBe(false);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("routes approval.requested to internal.approvals.internalRequestFromWorkflow", async () => {
    const runMutation = vi.fn().mockResolvedValue("appr-1");
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: ApprovalOrInterruptInput = {
      eventType: "approval.requested",
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      interruptId: "int-1",
      approvalRef: "shell.write",
      riskLevel: "high",
      displayArgs: '{"command":"<redacted>"}',
      summary: "ok?",
      hookToken: "int-1",
    };
    const result = await writer.writeApprovalOrInterrupt(input, idempotencyKey());
    expect(result.ok).toBe(true);
    expect(runMutation).toHaveBeenCalledTimes(1);
    const args = runMutation.mock.calls[0];
    // C3: arg names mirror `internalRequestFromWorkflow`'s validator exactly —
    // `displayArgs` (string) and `riskLevel`, NOT a bare `args` object (which
    // the Convex mutation rejects).
    expect(args?.[1]).toMatchObject({
      orgId: "org-1",
      employeeId: "emp-1",
      conversationId: "conv-1",
      intent: "shell.write",
      riskLevel: "high",
      displayArgs: '{"command":"<redacted>"}',
      hookToken: "int-1",
    });
    expect(args?.[1]).not.toHaveProperty("args");
  });

  it("rejects approval.requested with no hookToken (validation error, no Convex call)", async () => {
    const runMutation = vi.fn();
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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

  it("rejects writeAuditEvent when no Convex target exists", async () => {
    const runMutation = vi.fn();
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
    const input: AuditEventInput = {
      eventType: "run.started",
      orgId: "org-1",
      employeeId: "emp-1",
      agentRunId: "run-1",
      reason: "run started",
    };
    const result = await writer.writeAuditEvent(input, idempotencyKey());
    expect(result.ok).toBe(false);
    expect(runMutation).not.toHaveBeenCalled();
  });

  it("classifies thrown errors into ProjectionError via toProjectionError", async () => {
    const runMutation = vi.fn().mockRejectedValue(
      Object.assign(new Error("validation failed"), { code: "VALIDATION" }),
    );
    const writer = createConvexProjectionWriter({ runMutation, mutationRefs: REFS });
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
