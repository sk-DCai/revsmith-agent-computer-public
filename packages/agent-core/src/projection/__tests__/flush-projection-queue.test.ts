import { AgentRunEventSchema } from "@revsmith/capability-protocol";
import { describe, expect, it, vi } from "vitest";
import { err, ok, type Result } from "../../shared/result.js";
import { flushProjectionQueue } from "../flush-projection-queue.js";
import type { ProjectionQueueItem } from "../projection-queue-port.js";
import { createTestProjectionQueue } from "./projection-queue-test-helper.js";
import type { ProjectionError } from "../projection-error.js";
import type {
  ConvexProjectionWriter,
  IdempotencyKey,
  ProjectionContext,
} from "../projection-writer-port.js";

const context: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  conversationId: "conv-1",
  taskId: "task-1",
  agentRunId: "run-1",
};

function noopWriter(
  overrides: Partial<ConvexProjectionWriter> = {},
): ConvexProjectionWriter {
  const okWrite = async (): Promise<Result<void, ProjectionError>> =>
    ok(undefined);
  return {
    writeMessageTimeline: okWrite,
    writeTaskOrProject: okWrite,
    writeArtifactMetadata: okWrite,
    writeResultRefMetadata: okWrite,
    writeApprovalOrInterrupt: okWrite,
    writeAuditEvent: okWrite,
    writeDeliveryOutbox: okWrite,
    writeMemoryMutation: okWrite,
    ...overrides,
  };
}

const messageCreatedEvent = AgentRunEventSchema.parse({
  eventId: "evt-1",
  agentRunId: "run-1",
  seq: 1,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "message.created",
  payload: {
    messageId: "msg-1",
    role: "assistant",
    createdAt: "2026-05-26T00:00:00.000Z",
  },
});

const runStartedEvent = AgentRunEventSchema.parse({
  eventId: "evt-2",
  agentRunId: "run-1",
  seq: 2,
  createdAt: "2026-05-26T00:00:00.000Z",
  source: "harness",
  type: "run.started",
  payload: {
    config: {
      agentRunId: "run-1",
      agentThreadId: "thr-1",
      actor: { kind: "user", id: "user-1", orgId: "org-1" },
      model: { provider: "anthropic", modelId: "sonnet-4" },
      runtimeLocation: "desktop_agent_host",
      createdAt: "2026-05-26T00:00:00.000Z",
    },
  },
});

function queueItem(
  itemKind: ProjectionQueueItem["itemKind"],
  seq: number,
  payload: unknown,
): ProjectionQueueItem {
  return {
    itemId: `item-${itemKind}-${seq}`,
    itemKind,
    agentRunId: "run-1" as ProjectionQueueItem["agentRunId"],
    seq,
    payload,
    enqueuedAt: "2026-05-26T00:00:00.000Z",
  };
}

describe("flushProjectionQueue", () => {
  it("dispatches each queue item to the matching writer family and counts flushed", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, runStartedEvent));
    await queue.enqueue(queueItem("audit_event", 2, runStartedEvent));
    await queue.enqueue(queueItem("message_timeline", 3, messageCreatedEvent));

    const writeMessageTimeline = vi.fn().mockResolvedValue(ok(undefined));
    const writeTaskOrProject = vi.fn().mockResolvedValue(ok(undefined));
    const writeAuditEvent = vi.fn().mockResolvedValue(ok(undefined));
    const writer = noopWriter({
      writeMessageTimeline,
      writeTaskOrProject,
      writeAuditEvent,
    });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(3);
      expect(result.value.failed).toBe(0);
    }
    expect(writeTaskOrProject).toHaveBeenCalledTimes(1);
    expect(writeAuditEvent).toHaveBeenCalledTimes(1);
    // message_timeline mapper returns the input, but in our writer we count
    // it as flushed even when the writer returns ok(undefined); the writer
    // is the no-op noopWriter mock here.
    expect(writeMessageTimeline).toHaveBeenCalledTimes(1);
  });

  it("retries transient errors up to maxAttempts then marks failed", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, runStartedEvent));

    let calls = 0;
    const writeTaskOrProject = vi.fn(async () => {
      calls += 1;
      return err({ kind: "transient", message: "boom" }) as Result<
        void,
        ProjectionError
      >;
    });
    const writer = noopWriter({ writeTaskOrProject });

    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      retryPolicy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 4 },
      sleep,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(0);
      expect(result.value.failed).toBe(1);
    }
    expect(calls).toBe(3);
    // 2 sleeps between 3 attempts
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry validation / permission_denied / not_found / internal", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, runStartedEvent));

    const writeTaskOrProject = vi.fn(async () =>
      err({ kind: "validation", message: "bad" }) as Result<
        void,
        ProjectionError
      >,
    );
    const writer = noopWriter({ writeTaskOrProject });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      retryPolicy: { maxAttempts: 5 },
      sleep: async () => {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.failed).toBe(1);
    expect(writeTaskOrProject).toHaveBeenCalledTimes(1);
  });

  it("classifies a thrown error via toProjectionError and does not retry by default", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, runStartedEvent));

    const writeTaskOrProject = vi.fn(async () => {
      const error = new Error("NOT_FOUND: missing task");
      Object.assign(error, { code: "NOT_FOUND" });
      throw error;
    });
    const writer = noopWriter({ writeTaskOrProject });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.failed).toBe(1);
    expect(writeTaskOrProject).toHaveBeenCalledTimes(1);
  });

  it("stops processing further items when abortSignal fires mid-batch", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, runStartedEvent));
    await queue.enqueue(queueItem("task_or_project", 2, runStartedEvent));

    const controller = new AbortController();
    let calls = 0;
    const writeTaskOrProject = vi.fn(async () => {
      calls += 1;
      controller.abort();
      return ok(undefined);
    });
    const writer = noopWriter({ writeTaskOrProject });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      abortSignal: controller.signal,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    // The first writer call may already have reached Convex, but the batch is
    // not acknowledged because the second item was not processed. Idempotency
    // makes the first item safe to retry.
    if (result.ok) {
      expect(result.value.flushed).toBe(0);
      expect(result.value.failed).toBe(1);
    }
    expect(calls).toBe(1);
  });

  it("rejects an invalid retry policy", async () => {
    const queue = createTestProjectionQueue();
    const result = await flushProjectionQueue({
      queue,
      writer: noopWriter(),
      context,
      retryPolicy: { maxAttempts: 0 },
      sleep: async () => {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("treats an item with a non-AgentRunEvent payload as a validation failure", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, { not: "an-event" }));

    const result = await flushProjectionQueue({
      queue,
      writer: noopWriter(),
      context,
      sleep: async () => {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(0);
      expect(result.value.failed).toBe(1);
    }
  });

  it("does not let a terminal failure block a later direct approval payload", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(queueItem("task_or_project", 1, { not: "an-event" }));
    await queue.enqueue(
      queueItem("approval_or_interrupt", 2, {
        eventType: "approval.requested",
        orgId: "org-live",
        employeeId: "emp-live",
        conversationId: "conv-live",
        interruptId: "tool-call-live",
        approvalRef: "write file",
        interruptKind: "approval",
        riskLevel: "high",
        displayArgs: '{"path":"/workspace/example.txt"}',
        summary: "approval needed",
        hookToken: "desktop-approval:run-1:tool-call-live",
      }),
    );

    const writeApprovalOrInterrupt = vi.fn().mockResolvedValue(ok(undefined));
    const writer = noopWriter({ writeApprovalOrInterrupt });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(1);
      expect(result.value.failed).toBe(1);
    }
    expect(writeApprovalOrInterrupt).toHaveBeenCalledTimes(1);

    const second = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.flushed).toBe(0);
      expect(second.value.failed).toBe(0);
    }
  });

  it("flushes direct delivery_outbox payloads produced by channel routing", async () => {
    const queue = createTestProjectionQueue();
    await queue.enqueue(
      queueItem("delivery_outbox", 1, {
        orgId: "org-1",
        conversationId: "conv-1",
        kind: "assistant_message",
        markdown: "hello",
        target: {
          channelBindingId: "binding-1",
          senderId: "sender-1",
          format: "markdown",
        },
      }),
    );

    const writeDeliveryOutbox = vi.fn().mockResolvedValue(ok(undefined));
    const writer = noopWriter({ writeDeliveryOutbox });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(1);
      expect(result.value.failed).toBe(0);
    }
    expect(writeDeliveryOutbox).toHaveBeenCalledTimes(1);
    expect(writeDeliveryOutbox.mock.calls[0]?.[0]).toMatchObject({
      markdown: "hello",
      target: {
        channelBindingId: "binding-1",
        senderId: "sender-1",
      },
    });
  });

  it("C3: flushes a direct approval.requested payload (desktop suspend → Convex)", async () => {
    // The desktop suspend boundary enqueues a FULLY-FORMED approval.requested
    // direct payload (org/conversation/employee on the row, NOT on the drain
    // context — the desktop flushes with a sentinel context). Assert it routes
    // to `writeApprovalOrInterrupt` carrying the row-local fields, independent
    // of the provided `context`.
    const queue = createTestProjectionQueue();
    await queue.enqueue(
      queueItem("approval_or_interrupt", 1, {
        eventType: "approval.requested",
        orgId: "org:conv-desktop",
        employeeId: "emp-desktop",
        conversationId: "conv-desktop",
        interruptId: "tool-call-1",
        approvalRef: "write the report",
        interruptKind: "approval",
        riskLevel: "high",
        displayArgs: '{"path":"<redacted>"}',
        summary: "approval needed",
        hookToken: "desktop-approval:run-1:tool-call-1",
      }),
    );

    const writeApprovalOrInterrupt = vi.fn().mockResolvedValue(ok(undefined));
    // Deliberately pass a DIFFERENT context to prove the row fields win.
    const writer = noopWriter({ writeApprovalOrInterrupt });

    const result = await flushProjectionQueue({
      queue,
      writer,
      context,
      sleep: async () => {},
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.flushed).toBe(1);
      expect(result.value.failed).toBe(0);
    }
    expect(writeApprovalOrInterrupt).toHaveBeenCalledTimes(1);
    expect(writeApprovalOrInterrupt.mock.calls[0]?.[0]).toMatchObject({
      eventType: "approval.requested",
      orgId: "org:conv-desktop",
      conversationId: "conv-desktop",
      employeeId: "emp-desktop",
      riskLevel: "high",
      hookToken: "desktop-approval:run-1:tool-call-1",
    });
  });
});
