// Phase 08 Chunk 7: artifact-promotion policy port + decision shapes.
//
// DP-08-e (LOCKED): the Phase 08 default policy promotes ONLY on an
// explicit signal (`explicitPromote === true`). All other inputs skip.
// Policy-driven and auto-promotion variants ship in Phase 09 / Phase 13.
//
// The policy interface mirrors `task-promotion/task-promotion-policy.ts`
// but the input + decision shapes are artifact-specific:
//
//   - Input  : a candidate built from a harness `result-ref.promoted`
//              event or an `artifact.created` tool output. Carries the
//              identity tuple (orgId/employeeId/agentRunId), the source
//              tool name, the content shape (mimeType/sizeBytes), and
//              an `explicitPromote` boolean derived from the tool
//              descriptor or the user-facing flag.
//   - Decision: discriminated union by `kind`:
//                 - `{kind: "promote", draft: ArtifactDraft}` → handler
//                   re-parses the draft at the boundary and enqueues an
//                   `artifact_metadata` projection-queue item.
//                 - `{kind: "skip", reason: string}` → handler returns
//                   `outcome: "skipped"` with the reason string.

import { z } from "zod";
import {
  ArtifactDraftSchema,
  type ArtifactDraft,
} from "./artifact-draft.js";

const BoundedIdSchema = z.string().min(1).max(128);
// `.trim()` runs before `.min(1)`, so a whitespace-only `sourceToolName`
// (e.g. `"   "`) is rejected at the boundary instead of silently
// collapsing to an empty `deriveTitle` fallback in the policy.
const ToolNameSchema = z.string().trim().min(1).max(128);
const MimeTypeSchema = z.string().trim().min(1).max(256);
const SkipReasonSchema = z.string().min(1).max(256);

export const ArtifactPromotionEvaluationInputSchema = z
  .object({
    resultRefId: BoundedIdSchema,
    mimeType: MimeTypeSchema,
    // 0 is allowed (an empty file is still a candidate); cap at 32 GiB
    // so a buggy tool can't drag a `Number.MAX_SAFE_INTEGER` into the
    // projection-queue payload.
    sizeBytes: z
      .number()
      .int()
      .nonnegative()
      .max(32 * 1024 * 1024 * 1024),
    sourceToolName: ToolNameSchema,
    isUserFacing: z.boolean(),
    explicitPromote: z.boolean(),
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    agentRunId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    toolCallId: BoundedIdSchema.optional(),
  })
  .strict();

export type ArtifactPromotionEvaluationInput = z.infer<
  typeof ArtifactPromotionEvaluationInputSchema
>;

// Discriminated union by `kind` so call sites narrow with a single
// switch. `draft` on the promote branch is the canonical Convex-aligned
// input (see `artifact-draft.ts`).
const PromoteDecisionSchema = z.object({
  kind: z.literal("promote"),
  // Use `z.custom` so the outer schema stays a pure tag — the strict
  // shape check happens inside the policy / handler at construction
  // time via `ArtifactDraftSchema.parse`. This mirrors the
  // task-promotion pattern.
  draft: z.custom<ArtifactDraft>(
    (value) => typeof value === "object" && value !== null,
    { message: "draft must be an ArtifactDraft" },
  ),
});

const SkipDecisionSchema = z.object({
  kind: z.literal("skip"),
  reason: SkipReasonSchema,
});

export const ArtifactPromotionDecisionSchema = z.discriminatedUnion("kind", [
  PromoteDecisionSchema,
  SkipDecisionSchema,
]);

export type ArtifactPromotionDecision = z.infer<
  typeof ArtifactPromotionDecisionSchema
>;

export interface ArtifactPromotionPolicy {
  evaluate(
    input: ArtifactPromotionEvaluationInput,
  ): ArtifactPromotionDecision;
}

// Re-export the draft for callers that want both the policy interface
// and the draft shape from a single import.
export { ArtifactDraftSchema };
export type { ArtifactDraft };
