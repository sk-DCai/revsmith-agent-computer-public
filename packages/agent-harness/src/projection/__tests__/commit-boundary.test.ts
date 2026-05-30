// Unit tests for the commit-boundary detector/batcher (P2).
//
// Per the P2 doc Test plan (agent-harness): fires once per boundary type;
// `commitSeq` monotonic; batch contains only parts since last boundary.

import { describe, expect, it } from "vitest";
import {
  type CommitBatchPart,
  commitBatchIdempotencyKey,
  createCommitBoundaryTracker,
} from "../commit-boundary.js";

const CONTEXT = {
  agentRunId: "run_1",
  conversationId: "conv_1",
  orgId: "org:conv_1",
  employeeId: "emp_1",
} as const;

function textPart(messageId: string, text: string): CommitBatchPart {
  return {
    messageId,
    role: "assistant",
    kind: "chat",
    uiParts: [{ type: "text", text }],
  };
}

function toolPart(messageId: string): CommitBatchPart {
  return {
    messageId,
    role: "assistant",
    kind: "tool",
    uiParts: [
      { type: "tool-send_email", state: "output-available", output: "sent" },
    ],
  };
}

describe("createCommitBoundaryTracker", () => {
  it("emits one batch per boundary with parts since the last boundary", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });

    tracker.addPart(toolPart("m_tool"));
    tracker.addPart(textPart("m_text", "hello"));

    const first = tracker.commit("assistant_message_finalized");
    expect(first).not.toBeNull();
    expect(first?.commitSeq).toBe(1);
    expect(first?.reason).toBe("assistant_message_finalized");
    // De-dup is per messageId; two distinct ids => two part-groups.
    expect(first?.parts.map((p) => p.messageId)).toEqual(["m_tool", "m_text"]);
  });

  it("fires once per boundary: a second commit with no new parts is null", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });
    tracker.addPart(textPart("m1", "hi"));

    const first = tracker.commit("turn_end");
    expect(first).not.toBeNull();

    // No new parts since the boundary — must not emit or advance commitSeq.
    const second = tracker.commit("turn_end");
    expect(second).toBeNull();
    expect(tracker.currentCommitSeq()).toBe(1);
  });

  it("advances commitSeq monotonically across boundaries", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });

    tracker.addPart(textPart("m1", "a"));
    expect(tracker.commit("assistant_message_finalized")?.commitSeq).toBe(1);

    tracker.addPart(toolPart("m2"));
    expect(tracker.commit("suspend")?.commitSeq).toBe(2);

    tracker.addPart(textPart("m3", "c"));
    expect(tracker.commit("turn_end")?.commitSeq).toBe(3);
  });

  it("a batch carries only parts accumulated since the previous boundary", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });

    tracker.addPart(textPart("m1", "first turn"));
    const batch1 = tracker.commit("assistant_message_finalized");
    expect(batch1?.parts.map((p) => p.messageId)).toEqual(["m1"]);

    tracker.addPart(toolPart("m2"));
    const batch2 = tracker.commit("turn_end");
    // m1 must NOT reappear in the second batch.
    expect(batch2?.parts.map((p) => p.messageId)).toEqual(["m2"]);
  });

  it("collapses repeated snapshots of the same messageId to the latest", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });

    tracker.addPart(textPart("m1", "partial"));
    tracker.addPart(textPart("m1", "partial more"));
    tracker.addPart(textPart("m1", "final text"));

    const batch = tracker.commit("assistant_message_finalized");
    expect(batch?.parts.length).toBe(1);
    expect(batch?.parts[0]?.uiParts).toEqual([
      { type: "text", text: "final text" },
    ]);
  });

  it("tool-only batch (no assistant text) still emits at turn_end / suspend", () => {
    const tracker = createCommitBoundaryTracker({ context: CONTEXT });
    tracker.addPart(toolPart("m_tool"));

    const batch = tracker.commit("turn_end");
    expect(batch).not.toBeNull();
    expect(batch?.reason).toBe("turn_end");
    // No assistant text part-group — the batch carries only the tool row.
    expect(batch?.parts.every((p) => p.kind === "tool")).toBe(true);
  });

  it("builds a stable idempotency key from agentRunId + commitSeq", () => {
    expect(
      commitBatchIdempotencyKey({ agentRunId: "run_1", commitSeq: 3 }),
    ).toBe("run_1:3:message_timeline");
  });
});
