// Phase 08 Chunk 6: task-promotion policy port + decision shapes.
//
// DP-08-d (LOCKED): task promotion is tied to an explicit
// `create_task` / `task_created` event boundary, not `todos.updated`.
// `write_todos` stays harness-internal. A todo becomes a product task
// only through an explicit promotion event handler.
//
// This module defines the shared port + types used by:
//   - `policies/explicit-only.ts` — the Phase 08 default policy.
//   - `promotion-handler.ts` — the orchestrator that runs the policy
//     against an incoming promotion-candidate event and enqueues a
//     `task_or_project` projection item on a `promote` decision.
//
// The `PromotionReason` enum below is the AGENT-CORE reason — the
// harness-side trigger that the policy inspects. The Convex row
// records a SEPARATE product-side `promotionReason` enum
// (`PromotedTaskConvexReasonSchema` in `promoted-task-draft.ts`).
// Those two enums are intentionally distinct so that policy logic in
// agent-core does not leak into the durable Convex row vocabulary.

import { z } from "zod";
import type { PromotedTaskDraft } from "./promoted-task-draft.js";

const BoundedIdSchema = z.string().min(1).max(128);
const TitleSchema = z.string().min(1).max(256);
const DescriptionSchema = z.string().max(4000);
const DeferReasonSchema = z.string().min(1).max(256);
const TodoIdSchema = z.string().min(1).max(128);

const MetadataKeySchema = z.string().min(1).max(128);
const MetadataValueSchema = z.string().max(2000);

const PromotionEvaluationMetadataSchema = z
  .record(MetadataKeySchema, MetadataValueSchema)
  .refine((value) => Object.keys(value).length <= 32, {
    message: "metadata may contain at most 32 keys",
  });

export const PromotionReasonSchema = z.enum([
  "explicit_create_task",
  "todos_completed",
  "long_running",
  "schedule_request",
  "channel_trigger",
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
