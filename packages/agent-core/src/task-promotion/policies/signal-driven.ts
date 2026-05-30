// P6 — signal-driven task-promotion policy (the DEFAULT).
//
// memory-and-tasks.md "Auto-promotion (runtime-owned, not agent-declared)"
// (LOCKED). The runtime owns the existence decision. This policy maps ONE
// runtime signal (the `PromotionEvaluationInput.reason`) to a `PromotionDecision`:
//
//   - external_trigger / subtask_spawned / user_explicit (and the legacy
//     `explicit_create_task` alias) / approval_hit / artifact_produced
//       → ALWAYS promote.
//   - tool_call → promote IFF `toolClass ∈ {external, workspace}` (read OR
//     write both count). `local_compute` is NEVER itself a promotion signal
//     → defer (the same turn's artifact/approval promote independently).
//
// "Bias to promote" (design): over-promotion costs one structural digest row;
// under-promotion permanently loses the audit trail. So everything except a
// lone `local_compute` tool call promotes.
//
// On promote the draft carries:
//   - `promotionReasons` = the Convex product-side reason for THIS signal.
//   - `promotionMetadata = { toolName, toolClass, accessMode,
//     promotedByPolicyVersion }` (design's exact shape) for a tool_call; for
//     non-tool signals only `promotedByPolicyVersion` is stamped.
//
// The candidate lifecycle (start/promote/close/discard, first-wins, append
// later reasons) lives in `candidate-lifecycle.ts`; this policy is the pure
// per-signal decision the lifecycle consults.

import {
  PromotedTaskDraftSchema,
  type PromotedTaskConvexReason,
  type PromotedTaskDraft,
} from "../promoted-task-draft.js";
import type {
  PromotionDecision,
  PromotionEvaluationInput,
  PromotionReason,
  TaskPromotionPolicy,
} from "../task-promotion-policy.js";

// Bumped whenever the promotion rules change so a promotion decision is
// replayable/auditable across policy changes (design: "promotedByPolicyVersion
// is stamped"). Treat as an opaque tag.
export const SIGNAL_DRIVEN_POLICY_VERSION = "p6.signal-driven.v1" as const;

// Map an agent-core signal → the durable Convex product-side reason. The two
// vocabularies are intentionally distinct (see task-promotion-policy.ts).
const CONVEX_REASON_BY_SIGNAL: Readonly<
  Record<PromotionReason, PromotedTaskConvexReason>
> = {
  external_trigger: "external_trigger",
  subtask_spawned: "subtask_spawned",
  user_explicit: "user_explicit",
  explicit_create_task: "user_explicit",
  approval_hit: "approval_hit",
  artifact_produced: "artifact_produced",
  tool_call: "tool_used",
};

/**
 * Decide whether a single signal qualifies for promotion. Exported so the
 * candidate lifecycle can ask "would this signal promote?" without building a
 * draft.
 */
export function signalQualifies(input: PromotionEvaluationInput): boolean {
  if (input.reason !== "tool_call") return true;
  // `tool_call` qualifies only for external/workspace (read OR write).
  // local_compute (or an unclassified tool call) does NOT promote on its own.
  return input.toolClass === "external" || input.toolClass === "workspace";
}

function buildPromotionMetadata(
  input: PromotionEvaluationInput,
): Record<string, string> {
  const metadata: Record<string, string> = {
    promotedByPolicyVersion: SIGNAL_DRIVEN_POLICY_VERSION,
  };
  // Carry any caller-supplied bounded metadata through (title hints etc.).
  if (input.metadata) {
    for (const [key, value] of Object.entries(input.metadata)) {
      metadata[key] = value;
    }
  }
  if (input.reason === "tool_call") {
    if (input.toolName !== undefined) metadata.toolName = input.toolName;
    if (input.toolClass !== undefined) metadata.toolClass = input.toolClass;
    if (input.accessMode !== undefined) metadata.accessMode = input.accessMode;
  }
  return metadata;
}

function buildDraft(input: PromotionEvaluationInput): PromotedTaskDraft {
  const convexReason = CONVEX_REASON_BY_SIGNAL[input.reason];
  // The triggerType records the ORIGIN class. external_trigger/subtask map to
  // their own trigger types; everything else is a chat-driven task.
  const triggerType =
    input.reason === "external_trigger"
      ? "external_trigger"
      : input.reason === "subtask_spawned"
        ? "parent_task"
        : "chat";
  return PromotedTaskDraftSchema.parse({
    orgId: input.orgId,
    employeeId: input.employeeId,
    conversationId: input.sourceConversationId,
    sourceConversationId: input.sourceConversationId,
    parentTaskId: input.parentTaskId,
    title: input.candidateTitle,
    description: input.candidateDescription ?? "",
    sourceAgentRunId: input.agentRunId,
    sourceWorkflowRunId: input.workflowRunId,
    sourceTodoId: input.todoId,
    triggerType,
    promotionReasons: [convexReason],
    metadata: buildPromotionMetadata(input),
  });
}

/**
 * The P6 default promotion policy. `evaluate` is a pure per-signal decision:
 * promote on every qualifying signal, defer a lone `local_compute` tool call.
 */
export function createSignalDrivenPromotionPolicy(): TaskPromotionPolicy {
  return {
    evaluate(input: PromotionEvaluationInput): PromotionDecision {
      if (!signalQualifies(input)) {
        return {
          kind: "defer",
          reason: `signal-driven policy defers local_compute tool call ${
            input.toolName ?? "(unknown)"
          } — not a promotion signal`,
        };
      }
      return { kind: "promote", draft: buildDraft(input) };
    },
  };
}
