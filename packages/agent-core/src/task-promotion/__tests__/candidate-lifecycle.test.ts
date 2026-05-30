// P6 — candidate task lifecycle unit tests.

import { describe, expect, it, vi } from "vitest";
import {
  CandidateLifecycle,
  type CandidateLifecycleCallbacks,
} from "../candidate-lifecycle.js";
import { createSignalDrivenPromotionPolicy } from "../policies/signal-driven.js";
import type { PromotionEvaluationInput } from "../task-promotion-policy.js";

function makeLifecycle(callbacks?: CandidateLifecycleCallbacks) {
  let t = 0;
  let n = 0;
  return new CandidateLifecycle({
    policy: createSignalDrivenPromotionPolicy(),
    callbacks,
    now: () => (t += 1),
    idFactory: () => `cand-${(n += 1)}`,
  });
}

const startArgs = {
  orgId: "org-1",
  employeeId: "emp-1",
  agentRunId: "run-1",
  conversationId: "conv-1",
} as const;

function toolSignal(
  overrides: Partial<PromotionEvaluationInput> = {},
): PromotionEvaluationInput {
  return {
    reason: "tool_call",
    candidateTitle: "Look up Acme",
    agentRunId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    sourceConversationId: "conv-1",
    toolName: "hubspot_search",
    toolClass: "external",
    accessMode: "read",
    ...overrides,
  };
}

describe("CandidateLifecycle", () => {
  it("starts an OPEN candidate that is not yet a task", () => {
    const lc = makeLifecycle();
    const candidate = lc.start(startArgs);
    expect(candidate.state).toBe("open");
    expect(candidate.promotedAt).toBeNull();
    expect(candidate.reasons).toEqual([]);
  });

  it("promotes on the first qualifying signal and fires onPromote once", () => {
    const onPromote = vi.fn();
    const lc = makeLifecycle({ onPromote });
    lc.start(startArgs);
    const outcome = lc.observe(toolSignal());
    expect(outcome.kind).toBe("promoted");
    expect(onPromote).toHaveBeenCalledTimes(1);
    const current = lc.getCurrent();
    expect(current?.state).toBe("promoted");
    expect(current?.reasons).toEqual(["tool_used"]);
  });

  it("first-wins: a later qualifying signal appends a reason but does not re-promote", () => {
    const onPromote = vi.fn();
    const lc = makeLifecycle({ onPromote });
    lc.start(startArgs);
    lc.observe(toolSignal());
    const second = lc.observe({ reason: "artifact_produced", ...startArgsAsInput() });
    expect(second.kind).toBe("reason_appended");
    expect(onPromote).toHaveBeenCalledTimes(1);
    expect(lc.getCurrent()?.reasons).toEqual(["tool_used", "artifact_produced"]);
  });

  it("ignores a lone local_compute tool call (no promotion)", () => {
    const onPromote = vi.fn();
    const lc = makeLifecycle({ onPromote });
    lc.start(startArgs);
    const outcome = lc.observe(
      toolSignal({ toolClass: "local_compute", toolName: "result_read" }),
    );
    expect(outcome.kind).toBe("ignored");
    expect(onPromote).not.toHaveBeenCalled();
    expect(lc.getCurrent()?.state).toBe("open");
  });

  it("DISCARDS a candidate that never promoted — writes no task row", () => {
    const onTaskEnd = vi.fn();
    const onDiscard = vi.fn();
    const lc = makeLifecycle({ onTaskEnd, onDiscard });
    lc.start(startArgs);
    // Only a local_compute signal — never promotes.
    lc.observe(toolSignal({ toolClass: "local_compute" }));
    const close = lc.close();
    expect(close?.kind).toBe("discarded");
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onTaskEnd).not.toHaveBeenCalled();
    expect(lc.getCurrent()).toBeNull();
  });

  it("fires onTaskEnd (not discard) when a promoted candidate closes", () => {
    const onTaskEnd = vi.fn();
    const onDiscard = vi.fn();
    const lc = makeLifecycle({ onTaskEnd, onDiscard });
    lc.start(startArgs);
    lc.observe(toolSignal());
    const close = lc.close();
    expect(close?.kind).toBe("task_ended");
    expect(onTaskEnd).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it("starting a new candidate closes the previous one (boundary)", () => {
    const onTaskEnd = vi.fn();
    const lc = makeLifecycle({ onTaskEnd });
    lc.start(startArgs);
    lc.observe(toolSignal());
    // New intent boundary — implicitly closes the promoted candidate.
    lc.start({ ...startArgs });
    expect(onTaskEnd).toHaveBeenCalledTimes(1);
    expect(lc.getCurrent()?.state).toBe("open");
  });

  it("close is idempotent (second close is a no-op)", () => {
    const onTaskEnd = vi.fn();
    const lc = makeLifecycle({ onTaskEnd });
    lc.start(startArgs);
    lc.observe(toolSignal());
    expect(lc.close()?.kind).toBe("task_ended");
    expect(lc.close()).toBeNull();
    expect(onTaskEnd).toHaveBeenCalledTimes(1);
  });

  it("observe throws when there is no open candidate", () => {
    const lc = makeLifecycle();
    expect(() => lc.observe(toolSignal())).toThrow(/no open candidate/);
  });
});

function startArgsAsInput(): Omit<PromotionEvaluationInput, "reason"> {
  return {
    candidateTitle: "Generate the report",
    agentRunId: "run-1",
    orgId: "org-1",
    employeeId: "emp-1",
    sourceConversationId: "conv-1",
  };
}
