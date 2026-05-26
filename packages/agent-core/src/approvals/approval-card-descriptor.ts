// Phase 09 — approval card descriptor.
//
// Single source of truth for the display-safe approval shape consumed
// by `agent-ui`'s approval card components. UI never decides risk —
// it renders the descriptor produced by the engine
// (`approval-policy.ts`) and the formatter (`interrupt-formatter.ts`).
//
// Per DP-09-i: agent-ui re-exports these types so chat/timeline cards
// have one canonical shape. The dependency-direction contract was
// updated to allow `agent-ui → agent-core` for this re-export.

import { z } from "zod";
import type { ApprovalCategory } from "./category.js";
import { RiskLevelSchema } from "./risk-level.js";

// Decision-status union the UI needs to render the four card states.
// `pending` and `resolving` are UI-only states; `approved`/`denied`/
// `expired` mirror the Convex `approvals.status` literal union.
export const ApprovalDecisionStatusSchema = z.enum([
  "pending",
  "resolving",
  "approved",
  "denied",
  "expired",
]);
export type ApprovalDecisionStatus = z.infer<
  typeof ApprovalDecisionStatusSchema
>;

// Categories renderable by the UI. Engine-only categories
// (memory_write / artifact_promote / task_create) display as a generic
// "needs approval" card rather than a §13 template.
export const ApprovalCopyCategorySchema = z.enum([
  "shell_command",
  "dependency_install",
  "file_delete",
  "file_write",
  "folder_access",
  "saas_write",
  "memory_write",
  "artifact_promote",
  "task_create",
]);
export type ApprovalCopyCategory = z.infer<typeof ApprovalCopyCategorySchema>;

// Verify the UI category enum is a strict superset of the engine's
// risk category enum at compile time. If the engine adds a category,
// this expression fails type-checking until the UI enum is updated.
const _categoryParity: ApprovalCategory extends ApprovalCopyCategory
  ? true
  : never = true;
void _categoryParity;

export const ApprovalCopySchema = z
  .object({
    headline: z.string().min(1).max(280),
    detail: z.string().max(800).optional(),
    allowOnceLabel: z.string().min(1).max(64).optional(),
    alwaysAllowLabel: z.string().min(1).max(64).optional(),
    denyLabel: z.string().min(1).max(64).optional(),
    showDetailLabel: z.string().min(1).max(64).optional(),
  })
  .strict();
export type ApprovalCopy = z.infer<typeof ApprovalCopySchema>;

const BoundedId = (max: number): z.ZodType<string> => z.string().min(1).max(max);

// Sample-with-ellipsis shape used for delete previews
// (`docs/expected-behavior.md` §7 "Delete approval — special handling").
export const DeleteFileSampleSchema = z
  .object({
    samples: z.array(z.string().min(1).max(256)).max(20),
    totalCount: z.number().int().nonnegative(),
  })
  .strict();
export type DeleteFileSample = z.infer<typeof DeleteFileSampleSchema>;

export const GrantModeSchema = z.enum(["none", "reuse"]);
export type GrantMode = z.infer<typeof GrantModeSchema>;

export const ApprovalCardDescriptorSchema = z
  .object({
    id: BoundedId(128),
    interruptId: BoundedId(128).optional(),
    title: z.string().min(1).max(280),
    summary: z.string().max(800).optional(),
    risk: RiskLevelSchema,
    status: ApprovalDecisionStatusSchema,
    category: ApprovalCopyCategorySchema,
    copy: ApprovalCopySchema,
    // Optional Composio metadata (saas_write only).
    toolkit: z.string().min(1).max(64).optional(),
    targetSlug: z.string().min(1).max(128).optional(),
    // Existing reuse grant the user already holds (saved approval).
    grantId: BoundedId(128).optional(),
    // Hint to the UI about which buttons to show. file_delete must
    // never offer "Allow for this chat" (`expected-behavior.md` §7).
    suppressAlwaysAllow: z.boolean().optional(),
    deleteFileSamples: DeleteFileSampleSchema.optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type ApprovalCardDescriptor = z.infer<
  typeof ApprovalCardDescriptorSchema
>;
