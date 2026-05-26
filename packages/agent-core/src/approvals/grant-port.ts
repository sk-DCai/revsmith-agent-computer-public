// Phase 09 — grant port.
//
// Typed interface over the Convex `approvalGrants` queries:
//   - `internal.approvalGrants.lookupMatchingGrant`
//   - `internal.approvalGrants.internalWriteGrantForApproval`
//   - `internal.approvalGrants.revoke`
//
// Concrete implementations live OUTSIDE agent-core (apps/agent-worker /
// apps/web during transition). Phase 09 ships an in-memory test impl
// only so the engine can be unit-tested without a Convex deployment.
//
// The `GrantId` brand is a 1:1 stand-in for the Convex `Id<"approvalGrants">`
// at the agent-core boundary; the boundary adapter validates and unwraps.

import { z } from "zod";
import { GrantableApprovalCategorySchema } from "./category.js";
import { ReuseKeySchema } from "./reuse-key.js";

export const GrantIdSchema = z.string().min(1).max(128).brand<"GrantId">();
export type GrantId = z.infer<typeof GrantIdSchema>;

export const GrantMatchSpecificitySchema = z.enum([
  "task",
  "plan",
  "tool",
  "scope",
]);
export type GrantMatchSpecificity = z.infer<
  typeof GrantMatchSpecificitySchema
>;

export const GrantMatchSchema = z
  .object({
    grantId: GrantIdSchema,
    specificity: GrantMatchSpecificitySchema,
    scope: z.string().min(1).max(128),
    grantedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative().optional(),
    category: GrantableApprovalCategorySchema.optional(),
    commandFamily: z.string().min(1).max(64).optional(),
    groupingKey: z.string().min(1).max(256).optional(),
  })
  .strict();
export type GrantMatch = z.infer<typeof GrantMatchSchema>;

export const FindMatchingGrantRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    employeeId: z.string().min(1).max(128),
    scope: z.string().min(1).max(128),
    toolName: z.string().min(1).max(64).optional(),
    args: z.unknown().optional(),
    taskId: z.string().min(1).max(128).optional(),
    planId: z.string().min(1).max(128).optional(),
    reuseKey: ReuseKeySchema.optional(),
  })
  .strict();
export type FindMatchingGrantRequest = z.infer<
  typeof FindMatchingGrantRequestSchema
>;

export const ApprovalIdSchema = z
  .string()
  .min(1)
  .max(128)
  .brand<"ApprovalId">();
export type ApprovalId = z.infer<typeof ApprovalIdSchema>;

/**
 * GrantPort — the agent-core surface for reusable approval grants.
 *
 * Implementations:
 *   - `createInMemoryGrantPort()` for unit tests (this package).
 *   - Convex adapter in apps/agent-worker / apps/web — calls
 *     `lookupMatchingGrant` and `internalWriteGrantForApproval`.
 */
export interface GrantPort {
  findMatching(
    request: FindMatchingGrantRequest,
  ): Promise<GrantMatch | null>;
  /**
   * Idempotent: returns `null` when the source approval is not in
   * `approved` status, or returns the existing GrantId on retry.
   */
  writeForApproval(approvalId: ApprovalId): Promise<GrantId | null>;
  /** Soft-revoke (set expiresAt = now). Admin-only on the Convex side. */
  revoke(grantId: GrantId): Promise<void>;
}
