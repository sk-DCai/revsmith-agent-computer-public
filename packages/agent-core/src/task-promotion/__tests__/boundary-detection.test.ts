// P6 — task boundary + continuation detection unit tests.

import { describe, expect, it } from "vitest";
import { detectTaskBoundary } from "../boundary-detection.js";

describe("detectTaskBoundary", () => {
  it("starts a new task when there is no open candidate", () => {
    const d = detectTaskBoundary({
      promptText: "yes",
      hasOpenCandidate: false,
    });
    expect(d.action).toBe("new_task");
  });

  it("merges a short clarifying affirmation into the current task", () => {
    const d = detectTaskBoundary({
      promptText: "yes, test mode",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("continue");
    expect(d.signals.hasContinuationLead).toBe(true);
  });

  it("merges a short negation clarification", () => {
    const d = detectTaskBoundary({
      promptText: "no, the other one",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("continue");
  });

  it("treats an imperative new request as a new task even when short", () => {
    const d = detectTaskBoundary({
      promptText: "now look up Beacon Partners",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("new_task");
    expect(d.signals.hasNewTaskLead).toBe(true);
  });

  it("defaults to a new task for a long, non-clarifying prompt", () => {
    const d = detectTaskBoundary({
      promptText:
        "Pull the last 10 invoices from Stripe and tell me which customers are overdue and by how much",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("new_task");
  });

  it("does not merge a follow-up question (a question opens a new intent)", () => {
    const d = detectTaskBoundary({
      promptText: "what about Beacon?",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("new_task");
  });

  it("instruments the decision with observable signals", () => {
    const d = detectTaskBoundary({
      promptText: "ok",
      hasOpenCandidate: true,
    });
    expect(d.signals.wordCount).toBe(1);
    expect(d.signals.hadOpenCandidate).toBe(true);
    expect(d.action).toBe("continue");
  });

  it("defaults to new_task on an empty prompt with an open candidate", () => {
    const d = detectTaskBoundary({
      promptText: "   ",
      hasOpenCandidate: true,
    });
    expect(d.action).toBe("new_task");
  });
});
