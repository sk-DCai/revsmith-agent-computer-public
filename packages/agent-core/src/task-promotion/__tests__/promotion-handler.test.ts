import {
  createInMemoryProjectionQueue,
  type ProjectionFlushHandler,
  type ProjectionQueueItem,
  type ProjectionQueuePort,
} from "@revsmith/agent-harness";
import { describe, expect, it } from "vitest";
import type { ProjectionContext } from "../../projection/projection-writer-port.js";
import { createSignalDrivenPromotionPolicy } from "../policies/signal-driven.js";
import type { PromotedTaskDraft } from "../promoted-task-draft.js";
import {
  handlePromotionRequest,
  type PromotionCandidateEvent,
} from "../promotion-handler.js";
import type {
  PromotionDecision,
  PromotionEvaluationInput,
  TaskPromotionPolicy,
} from "../task-promotion-policy.js";

const context: ProjectionContext = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
  workflowRunId: "wfr-1",
};

const baseCandidate: PromotionEvaluationInput = {
  reason: "explicit_create_task",
  candidateTitle: "Draft compliance update",
  candidateDescription: "Outline the new disclosure requirements.",
  agentRunId: "run-1",
  orgId: "org-1",
  employeeId: "emp-1",
  workflowRunId: "wfr-1",
  sourceConversationId: "conv-1",
  todoId: "todo-7",
};

const baseEvent: PromotionCandidateEvent = {
  candidate: baseCandidate,
  createdAt: Date.parse("2026-05-26T00:00:00.000Z"),
};

// Shim the neverthrow `Ok<void, HarnessError>` that the harness queue
// expects without taking a runtime dep on neverthrow (agent-core's deps
// are locked to zod + workspace packages, see DP-08-k). The queue only
// calls `.isErr()` on the handler result.
const HANDLER_OK = {
  value: undefined,
  isOk(): boolean {
    return true;
  },
  isErr(): boolean {
    return false;
  },
} as unknown as Awaited<ReturnType<ProjectionFlushHandler>>;

async function drainQueue(
  queue: ProjectionQueuePort,
): Promise<ProjectionQueueItem[]> {
  const collected: ProjectionQueueItem[] = [];
  const handler: ProjectionFlushHandler = async (batch) => {
    for (const item of batch) {
      collected.push(item);
    }
    return HANDLER_OK;
  };
  await queue.flush(handler, { maxBatch: 100 });
  return collected;
}

describe("handlePromotionRequest", () => {
  it("enqueues a task_or_project item and returns promoted outcome on explicit reason", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();

    const result = await handlePromotionRequest({
      event: baseEvent,
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("promoted");
    if (result.value.outcome !== "promoted") return;
    expect(result.value.taskDraft.title).toBe("Draft compliance update");
    expect(result.value.taskDraft.sourceAgentRunId).toBe("run-1");
    expect(result.value.taskDraft.sourceTodoId).toBe("todo-7");
    expect(result.value.idempotencyKey.startsWith("run-1:")).toBe(true);
    expect(result.value.idempotencyKey.endsWith(":task_or_project")).toBe(true);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.itemKind).toBe("task_or_project");
    expect(item.agentRunId).toBe("run-1");
    expect(item.idempotencyKey).toBe(result.value.idempotencyKey);
    expect(item.payload).toMatchObject({
      title: "Draft compliance update",
      sourceAgentRunId: "run-1",
      sourceTodoId: "todo-7",
      status: "running_active",
    });
  });

  it("returns deferred and does not enqueue on a lone local_compute tool call", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();

    const result = await handlePromotionRequest({
      event: {
        ...baseEvent,
        candidate: {
          ...baseCandidate,
          reason: "tool_call",
          toolName: "result_read",
          toolClass: "local_compute",
          accessMode: "read",
        },
      },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("deferred");
    if (result.value.outcome !== "deferred") return;
    expect(result.value.reason).toMatch(/local_compute/);

    const items = await drainQueue(queue);
    expect(items).toHaveLength(0);
  });

  it("is idempotent on (agentRunId, todoId): second promote yields the same key", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();

    const first = await handlePromotionRequest({
      event: baseEvent,
      policy,
      queue,
      context,
    });
    const second = await handlePromotionRequest({
      event: baseEvent,
      policy,
      queue,
      context,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "promoted" ||
      second.value.outcome !== "promoted"
    )
      return;
    expect(first.value.idempotencyKey).toBe(second.value.idempotencyKey);

    // In-memory queue dedupes by idempotency key, so only one item is
    // actually present.
    const items = await drainQueue(queue);
    expect(items).toHaveLength(1);
  });

  it("derives a stable key from candidateTitle when todoId is absent", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();
    const candidate: PromotionEvaluationInput = {
      ...baseCandidate,
      todoId: undefined,
    };

    const first = await handlePromotionRequest({
      event: { ...baseEvent, candidate },
      policy,
      queue,
      context,
    });
    const second = await handlePromotionRequest({
      event: { ...baseEvent, candidate },
      policy,
      queue,
      context,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    if (
      first.value.outcome !== "promoted" ||
      second.value.outcome !== "promoted"
    )
      return;
    expect(first.value.idempotencyKey).toBe(second.value.idempotencyKey);
  });

  it("rejects an event whose candidate identity does not match the context", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();

    const result = await handlePromotionRequest({
      event: {
        ...baseEvent,
        candidate: { ...baseCandidate, orgId: "org-2" },
      },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("rejects a malformed event payload via Zod boundary parse", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();

    const result = await handlePromotionRequest({
      event: { not: "an event" },
      policy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("surfaces a validation error when the policy produces an invalid draft", async () => {
    const queue = createInMemoryProjectionQueue();
    const badPolicy: TaskPromotionPolicy = {
      evaluate(): PromotionDecision {
        // Returning a draft with an invalid (empty) title exercises the
        // boundary re-parse safety net. Cast via `unknown` because we
        // intentionally violate the draft contract here.
        return {
          kind: "promote",
          draft: { title: "" } as unknown as PromotedTaskDraft,
        };
      },
    };

    const result = await handlePromotionRequest({
      event: baseEvent,
      policy: badPolicy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("surfaces an internal error when the policy throws", async () => {
    const queue = createInMemoryProjectionQueue();
    const explodingPolicy: TaskPromotionPolicy = {
      evaluate(): PromotionDecision {
        throw new Error("boom");
      },
    };

    const result = await handlePromotionRequest({
      event: baseEvent,
      policy: explodingPolicy,
      queue,
      context,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("internal");
    expect(result.error.message).toContain("boom");
  });

  it("uses idFactory when provided", async () => {
    const queue = createInMemoryProjectionQueue();
    const policy = createSignalDrivenPromotionPolicy();
    let calls = 0;
    const idFactory = () => {
      calls += 1;
      return `custom-id-${calls}`;
    };

    const result = await handlePromotionRequest({
      event: baseEvent,
      policy,
      queue,
      context,
      idFactory,
    });
    expect(result.ok).toBe(true);
    expect(calls).toBe(1);

    const items = await drainQueue(queue);
    expect(items[0]?.itemId).toBe("custom-id-1");
  });
});
