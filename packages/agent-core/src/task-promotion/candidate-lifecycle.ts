// P6 — candidate task lifecycle (runtime-owned, agent-core policy).
//
// memory-and-tasks.md "Candidate lifecycle" (LOCKED):
//   1. Every new user intent starts a CANDIDATE (not yet a row).
//   2. The runtime PROMOTES the candidate on the FIRST qualifying signal.
//   3. The runtime CLOSES the candidate at the next user-intent boundary, turn
//      end, cancellation, or explicit completion.
//   4. If NO qualifying signal occurred, DISCARD the candidate — keep only the
//      message transcript, write no task row.
//
// First-wins: the first qualifying signal promotes; later qualifying signals
// APPEND to `promotionReasons[]` for context but do NOT re-promote.
//
// This module is pure in-memory state (no Convex, no SQLite, no LLM). It is the
// agent-core half of the split: agent-harness OBSERVES the runtime signals
// (tool executed, approval hit, artifact produced) and feeds them here; this
// decides promotion. The host wires the `onPromote` / `onClose` callbacks to
// the projection queue + the task-digest draft writer (agent-harness).
//
// NO LLM on the hot path: promotion is the pure signal test in
// `signal-driven.ts`; boundary/continuation detection is the heuristic in
// `boundary-detection.ts`.

import { signalQualifies } from "./policies/signal-driven.js";
import type { PromotedTaskConvexReason } from "./promoted-task-draft.js";
import type {
  PromotionDecision,
  PromotionEvaluationInput,
  TaskPromotionPolicy,
} from "./task-promotion-policy.js";

export type CandidateState = "open" | "promoted" | "closed" | "discarded";

/** A live candidate task being tracked across one user-intent arc. */
export interface CandidateTask {
  readonly candidateId: string;
  readonly orgId: string;
  readonly employeeId: string;
  readonly agentRunId: string;
  readonly conversationId: string | undefined;
  /** A working title; the agent may name the task but never decides it exists. */
  title: string;
  state: CandidateState;
  /** The promote decision produced on the first qualifying signal, if any. */
  promoteDecision: Extract<PromotionDecision, { kind: "promote" }> | null;
  /** Append-only signal log (first-wins promotion; later signals append). */
  readonly reasons: PromotedTaskConvexReason[];
  readonly startedAt: number;
  promotedAt: number | null;
  endedAt: number | null;
}

/** Outcome of observing a single signal against a candidate. */
export type ObserveOutcome =
  | { readonly kind: "promoted"; readonly candidate: CandidateTask }
  | { readonly kind: "reason_appended"; readonly candidate: CandidateTask }
  | { readonly kind: "ignored"; readonly candidate: CandidateTask };

/** Outcome of closing a candidate. */
export type CloseOutcome =
  | { readonly kind: "task_ended"; readonly candidate: CandidateTask }
  | { readonly kind: "discarded"; readonly candidate: CandidateTask };

const CONVEX_REASON_BY_SIGNAL: Readonly<
  Record<PromotionEvaluationInput["reason"], PromotedTaskConvexReason>
> = {
  external_trigger: "external_trigger",
  subtask_spawned: "subtask_spawned",
  user_explicit: "user_explicit",
  explicit_create_task: "user_explicit",
  approval_hit: "approval_hit",
  artifact_produced: "artifact_produced",
  tool_call: "tool_used",
};

export interface CandidateLifecycleCallbacks {
  /** Fired exactly once, when the candidate is first promoted. */
  readonly onPromote?: (candidate: CandidateTask) => void;
  /** Fired once when a promoted candidate closes (drives the task-end pipeline). */
  readonly onTaskEnd?: (candidate: CandidateTask) => void;
  /** Fired once when a never-promoted candidate is discarded (no task row). */
  readonly onDiscard?: (candidate: CandidateTask) => void;
}

export interface CandidateLifecycleDeps {
  readonly policy: TaskPromotionPolicy;
  readonly callbacks?: CandidateLifecycleCallbacks;
  /** Test seam for the clock; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Test seam for candidate id generation. */
  readonly idFactory?: () => string;
}

export interface StartCandidateArgs {
  readonly orgId: string;
  readonly employeeId: string;
  readonly agentRunId: string;
  readonly conversationId?: string;
  readonly title?: string;
}

/**
 * Tracks at most one OPEN candidate at a time (one user-intent arc). Starting a
 * new candidate closes the previous one (boundary). The host drives this with
 * boundary/continuation detection (see `boundary-detection.ts`).
 */
export class CandidateLifecycle {
  private readonly policy: TaskPromotionPolicy;
  private readonly callbacks: CandidateLifecycleCallbacks;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private current: CandidateTask | null = null;
  private counter = 0;

  constructor(deps: CandidateLifecycleDeps) {
    this.policy = deps.policy;
    this.callbacks = deps.callbacks ?? {};
    this.now = deps.now ?? (() => Date.now());
    this.idFactory =
      deps.idFactory ?? (() => `cand-${(this.counter += 1)}-${this.now()}`);
  }

  /** The currently-open candidate, if any. */
  getCurrent(): CandidateTask | null {
    return this.current;
  }

  /**
   * Start a new candidate, closing any currently-open one first (a boundary).
   * Returns the new candidate. The new candidate is NOT a task row — it becomes
   * one only on the first qualifying signal.
   */
  start(args: StartCandidateArgs): CandidateTask {
    // Boundary: close the prior candidate (fires task-end if it was promoted,
    // discard otherwise).
    this.close();
    const candidate: CandidateTask = {
      candidateId: this.idFactory(),
      orgId: args.orgId,
      employeeId: args.employeeId,
      agentRunId: args.agentRunId,
      conversationId: args.conversationId,
      title: args.title ?? "Untitled task",
      state: "open",
      promoteDecision: null,
      reasons: [],
      startedAt: this.now(),
      promotedAt: null,
      endedAt: null,
    };
    this.current = candidate;
    return candidate;
  }

  /**
   * Observe a runtime signal against the current candidate. The first
   * qualifying signal promotes; later qualifying signals append their reason
   * but do not re-promote. A non-qualifying signal (lone local_compute tool
   * call) is ignored.
   */
  observe(input: PromotionEvaluationInput): ObserveOutcome {
    const candidate = this.current;
    if (!candidate || candidate.state === "closed" || candidate.state === "discarded") {
      throw new Error(
        "CandidateLifecycle.observe called with no open candidate — call start() first",
      );
    }
    if (!signalQualifies(input)) {
      return { kind: "ignored", candidate };
    }
    const convexReason = CONVEX_REASON_BY_SIGNAL[input.reason];
    if (candidate.state === "promoted") {
      // First-wins: append the reason for context, do not re-promote.
      if (!candidate.reasons.includes(convexReason)) {
        candidate.reasons.push(convexReason);
      }
      return { kind: "reason_appended", candidate };
    }
    // First qualifying signal — promote.
    const decision = this.policy.evaluate(input);
    if (decision.kind !== "promote") {
      // The lifecycle's `signalQualifies` already gated non-qualifying signals,
      // so a defer here means a custom policy disagreed — treat as ignored.
      return { kind: "ignored", candidate };
    }
    candidate.state = "promoted";
    candidate.promoteDecision = decision;
    candidate.promotedAt = this.now();
    candidate.reasons.push(convexReason);
    if (decision.draft.title.length > 0) {
      candidate.title = decision.draft.title;
    }
    this.callbacks.onPromote?.(candidate);
    return { kind: "promoted", candidate };
  }

  /**
   * Close the current candidate. A promoted candidate fires the task-end
   * pipeline (`onTaskEnd`); a never-promoted candidate is discarded
   * (`onDiscard`) and writes NO task row. Idempotent: a second close is a no-op.
   */
  close(): CloseOutcome | null {
    const candidate = this.current;
    if (!candidate) return null;
    if (candidate.state === "closed" || candidate.state === "discarded") {
      return null;
    }
    candidate.endedAt = this.now();
    if (candidate.state === "promoted") {
      candidate.state = "closed";
      this.callbacks.onTaskEnd?.(candidate);
      this.current = null;
      return { kind: "task_ended", candidate };
    }
    // Open but never promoted → discard (keep only the transcript).
    candidate.state = "discarded";
    this.callbacks.onDiscard?.(candidate);
    this.current = null;
    return { kind: "discarded", candidate };
  }
}
