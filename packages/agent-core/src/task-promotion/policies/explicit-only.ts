// Phase 08 Chunk 6: explicit-only task-promotion policy.
//
// DP-08-d (LOCKED): promote only on `reason === "explicit_create_task"`.
// All other reasons defer with a descriptive `reason` string. This is the
// Phase 08 default. Policy-driven promotion variants (long-running,
// scheduled, channel-triggered) ship in Phase 09 / Phase 13.
//
// Phase 09 / Phase 13: add policy-driven promotion (long-running,
// scheduled, channel-triggered).

import {
  PromotedTaskDraftSchema,
  type PromotedTaskDraft,
} from "../promoted-task-draft.js";
import type {
  PromotionDecision,
  PromotionEvaluationInput,
  TaskPromotionPolicy,
} from "../task-promotion-policy.js";

const DEFER_REASON_BY_INPUT: Readonly<Record<string, string>> = {
  todos_completed: "explicit-only policy ignores todos_completed reason",
  long_running: "explicit-only policy ignores long_running reason",
  schedule_request: "explicit-only policy ignores schedule_request reason",
  channel_trigger: "explicit-only policy ignores channel_trigger reason",
};

function buildDraft(input: PromotionEvaluationInput): PromotedTaskDraft {
  // PromotedTaskDraftSchema fills sensible defaults (status, priority,
  // promotionReasons, triggerType) — we feed the raw evaluation input
  // through it so the boundary parse is the single source of truth for
  // shape + defaults.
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
    metadata: input.metadata,
  });
}

export function createExplicitOnlyPromotionPolicy(): TaskPromotionPolicy {
  return {
    evaluate(input: PromotionEvaluationInput): PromotionDecision {
      if (input.reason === "explicit_create_task") {
        return { kind: "promote", draft: buildDraft(input) };
      }
      const reason =
        DEFER_REASON_BY_INPUT[input.reason] ??
        `explicit-only policy defers reason ${input.reason}`;
      return { kind: "defer", reason };
    },
  };
}
