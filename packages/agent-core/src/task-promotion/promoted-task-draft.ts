// Phase 08 Chunk 6: promoted-task draft schema.
//
// Mirrors the agent-facing Convex mutation
// `internal.tasks.internalCreateForAgent` arg shape (see
// `packages/convex/convex/tasks.ts`). The projector for the
// `task_or_project` family today only handles status patches via
// `internalUpdateProjection`; this draft is consumed by Chunk 6's
// promotion handler, which enqueues a `task_or_project` projection item
// whose payload mirrors a `run.started` event (so the existing mapper
// path continues to work) and the draft itself rides along as the
// canonical Convex input for the Phase 14 wiring step that will replace
// the lifecycle-only mapper with a true create-task path.
//
// Field names match `internalCreateForAgent` verbatim so the draft can be
// passed straight through to Convex once the Phase 14 wiring lands. The
// Convex `status` validator does NOT include `"pending"` — the canonical
// agent-create path always inserts `"running_active"`. We therefore
// default the draft's status to `"running_active"` and reject any value
// outside the locked `taskStatusValidator` literal set. See Risk note in
// the worker report.

import { z } from "zod";

const BoundedIdSchema = z.string().min(1).max(128);
const TitleSchema = z.string().min(1).max(256);
const DescriptionSchema = z.string().max(4000);
const ShortStringSchema = z.string().max(256);

// Mirrors `taskStatusValidator` in `packages/convex/convex/tasks.ts`.
// The Convex mutation rejects anything else, so we reject early here to
// keep the boundary tight.
export const PromotedTaskStatusSchema = z.enum([
  "running_active",
  "waiting_approval",
  "waiting_user_input",
  "waiting_external",
  "completed",
  "cancelled",
  "failed",
  "expired",
]);

export type PromotedTaskStatus = z.infer<typeof PromotedTaskStatusSchema>;

// Mirrors `taskPriorityValidator` in `packages/convex/convex/tasks.ts`.
export const PromotedTaskPrioritySchema = z.enum([
  "low",
  "normal",
  "high",
  "urgent",
]);

export type PromotedTaskPriority = z.infer<typeof PromotedTaskPrioritySchema>;

// Mirrors `taskPromotionReasonValidator` in
// `packages/convex/convex/tasks.ts`. The promotion REASON the Convex row
// records is the product-side reason taxonomy (`user_explicit`,
// `external_trigger`, etc.). The agent-core "promotion reason" enum on
// `task-promotion-policy.ts` is the HARNESS-side trigger that the policy
// inspects to decide whether to promote — those two enums are different
// concerns and should not be merged.
export const PromotedTaskConvexReasonSchema = z.enum([
  "tool_used",
  "artifact_produced",
  "approval_hit",
  "external_trigger",
  "failure",
  "cancelled",
  "subtask_spawned",
  "user_explicit",
]);

export type PromotedTaskConvexReason = z.infer<
  typeof PromotedTaskConvexReasonSchema
>;

const MetadataKeySchema = z.string().min(1).max(128);
const MetadataValueSchema = z.string().max(2000);

// Bounded record metadata. Convex accepts `v.any()` here; we cap key
// count and per-value length so the projection-queue item stays under the
// per-item byte budget and we never accidentally relay unbounded tool
// output as metadata.
export const PromotedTaskMetadataSchema = z
  .record(MetadataKeySchema, MetadataValueSchema)
  .refine((value) => Object.keys(value).length <= 32, {
    message: "metadata may contain at most 32 keys",
  });

export type PromotedTaskMetadata = z.infer<typeof PromotedTaskMetadataSchema>;

export const PromotedTaskDraftSchema = z
  .object({
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    parentTaskId: BoundedIdSchema.optional(),
    projectId: BoundedIdSchema.optional(),
    title: TitleSchema,
    description: DescriptionSchema.default(""),
    status: PromotedTaskStatusSchema.default("running_active"),
    priority: PromotedTaskPrioritySchema.default("normal"),
    sourceAgentRunId: BoundedIdSchema,
    sourceWorkflowRunId: BoundedIdSchema.optional(),
    sourceConversationId: BoundedIdSchema.optional(),
    sourceTodoId: ShortStringSchema.optional(),
    triggerType: ShortStringSchema.default("user_explicit"),
    promotionReasons: z
      .array(PromotedTaskConvexReasonSchema)
      .max(8)
      .default(["user_explicit"]),
    metadata: PromotedTaskMetadataSchema.optional(),
  })
  .strict();

export type PromotedTaskDraft = z.infer<typeof PromotedTaskDraftSchema>;
