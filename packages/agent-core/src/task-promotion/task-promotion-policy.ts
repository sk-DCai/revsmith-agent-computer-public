// Task-promotion policy port + decision shapes.
//
// P6 (signal-driven task promotion, memory-and-tasks.md "Auto-promotion
// (runtime-owned, not agent-declared)" — LOCKED): the runtime owns the
// existence decision. A task is promoted on the FIRST qualifying runtime
// signal (external trigger, subtask spawn, user explicit, approval/input
// gate, artifact, or the first tool call against an external/workspace
// surface — read OR write). `local_compute` is NEVER itself a signal. The
// agent may NAME a task but never decides it exists.
//
// This module defines the shared port + types used by:
//   - `policies/signal-driven.ts` — the P6 DEFAULT policy.
//   - `promotion-handler.ts` — the orchestrator that runs the policy
//     against an incoming promotion-candidate event and enqueues a
//     `task_or_project` projection item on a `promote` decision.
//   - `candidate-lifecycle.ts` — the stateful candidate tracker that feeds
//     signals to the policy and decides start/promote/close/discard.
//
// The `PromotionReason` enum below is the AGENT-CORE signal vocabulary — the
// harness-side runtime fact the policy inspects. The Convex row records a
// SEPARATE product-side `promotionReason` enum (`PromotedTaskConvexReasonSchema`
// in `promoted-task-draft.ts`). The two are mapped (see `signal-driven.ts`)
// but kept distinct so policy logic in agent-core does not leak into the
// durable Convex row vocabulary.

import { z } from "zod";
// W1-L3 boundary move: pull the promotion-class enums from the zod-only
// `capability-protocol` leaf instead of the bare `@revsmith/agent-harness`
// barrel (which drags `better-sqlite3`/`@workflow/ai`). This severs the
// bare-barrel VALUE edge from agent-core.
import {
  ToolAccessModeSchema,
  ToolClassSchema,
} from "@revsmith/capability-protocol";
import { createSignalDrivenPromotionPolicy } from "./policies/signal-driven.js";
import type { PromotedTaskDraft } from "./promoted-task-draft.js";

const BoundedIdSchema = z.string().min(1).max(128);
const TitleSchema = z.string().min(1).max(256);
const DescriptionSchema = z.string().max(4000);
const DeferReasonSchema = z.string().min(1).max(256);
const TodoIdSchema = z.string().min(1).max(128);
const ShortStringSchema = z.string().min(1).max(256);

const MetadataKeySchema = z.string().min(1).max(128);
const MetadataValueSchema = z.string().max(2000);

const PromotionEvaluationMetadataSchema = z
  .record(MetadataKeySchema, MetadataValueSchema)
  .refine((value) => Object.keys(value).length <= 32, {
    message: "metadata may contain at most 32 keys",
  });

// P6 signal vocabulary (memory-and-tasks.md "Qualifying signals" table —
// LOCKED). These are runtime-observable durable facts. `tool_call` is the
// binary tool-surface signal; the policy inspects its `toolClass`/`accessMode`
// (in the input) to decide whether it qualifies (external/workspace promote;
// local_compute does not). The legacy `explicit_create_task` value is kept as
// an alias for `user_explicit` so the agent-facing `create_task` tool path
// keeps working without a separate code path.
export const PromotionReasonSchema = z.enum([
  "external_trigger",
  "subtask_spawned",
  "user_explicit",
  "approval_hit",
  "artifact_produced",
  "tool_call",
  // Legacy alias for the agent-facing create_task tool → user_explicit.
  "explicit_create_task",
]);

export type PromotionReason = z.infer<typeof PromotionReasonSchema>;

export const PromotionEvaluationInputSchema = z
  .object({
    reason: PromotionReasonSchema,
    candidateTitle: TitleSchema,
    candidateDescription: DescriptionSchema.optional(),
    parentTaskId: BoundedIdSchema.optional(),
    agentRunId: BoundedIdSchema,
    workflowRunId: BoundedIdSchema.optional(),
    sourceConversationId: BoundedIdSchema.optional(),
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    todoId: TodoIdSchema.optional(),
    metadata: PromotionEvaluationMetadataSchema.optional(),
    // P6: tool-surface signal context. Present when `reason === "tool_call"`.
    // The runtime (agent-harness) reads `toolClass`/`accessMode` off the
    // executed tool's registry descriptor and threads them here; the policy
    // (agent-core) DECIDES whether the tool qualifies. `local_compute` never
    // qualifies on its own.
    toolName: ShortStringSchema.optional(),
    toolClass: ToolClassSchema.optional(),
    accessMode: ToolAccessModeSchema.optional(),
  })
  .strict();

export type PromotionEvaluationInput = z.infer<
  typeof PromotionEvaluationInputSchema
>;

// Decision is a discriminated union by `kind` so call sites narrow with
// a single switch. `draft` on the promote branch is the canonical
// Convex-aligned input (see `promoted-task-draft.ts`).
const PromoteDecisionSchema = z.object({
  kind: z.literal("promote"),
  // We accept any PromotedTaskDraft shape here; the schema's own strict
  // checks run at construction time inside the policy / handler so this
  // outer schema stays a pure tag.
  draft: z.custom<PromotedTaskDraft>(
    (value) => typeof value === "object" && value !== null,
    { message: "draft must be a PromotedTaskDraft" },
  ),
});

const DeferDecisionSchema = z.object({
  kind: z.literal("defer"),
  reason: DeferReasonSchema,
});

export const PromotionDecisionSchema = z.discriminatedUnion("kind", [
  PromoteDecisionSchema,
  DeferDecisionSchema,
]);

export type PromotionDecision = z.infer<typeof PromotionDecisionSchema>;

export interface TaskPromotionPolicy {
  evaluate(input: PromotionEvaluationInput): PromotionDecision;
}

/**
 * The DEFAULT task-promotion policy (P6): runtime-owned, signal-driven. This
 * replaced the Phase 08 explicit-only policy outright (no flag, no compat —
 * pre-launch). Hosts that want the default promotion behavior call this; the
 * candidate lifecycle (`candidate-lifecycle.ts`) consults it.
 *
 * `signal-driven.ts` only imports TYPES from this module, so this re-export is
 * not a runtime cycle.
 */
export function createDefaultPromotionPolicy(): TaskPromotionPolicy {
  return createSignalDrivenPromotionPolicy();
}
