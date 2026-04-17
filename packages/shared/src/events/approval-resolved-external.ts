// `approval.resolved_external` — approval resolved via an out-of-band channel
// (Slack interactive button, SMS confirmation code, email click-through).
//
// Ported shape from:
//   old repo: `src/lib/engine/approval-engine.ts` (resolveApproval, handling
//             of 'exec.approval.resolved' / 'plugin.approval.resolved' frames)
//   old repo: `src/lib/openclaw/event-mapper.ts` (mapApprovalResolved)
//   new repo: `apps/web/convex/approvals.ts` (`internalResolve` args)
//
// This event maps 1:1 onto `internal.approvals.internalResolve`. The bridge
// is responsible for authenticating the external actor (Slack signature,
// SMS code check, etc.) before emitting the event — Convex trusts the
// `userId` field as the resolver identity because the bridge already verified
// it.

import { z } from "zod";

// Matches `resolvedStatusValidator` in convex/approvals.ts. 'expired' is not
// a valid external resolution outcome (that's the scheduler sweep's job),
// so we omit it here.
export const externalDecisionSchema = z.union([
  z.literal("approved"),
  z.literal("rejected"),
]);

// Identifies the channel that carried the resolution. Matches the
// `resolvedVia` field on the Approval row (old prisma schema stored this as
// a free-form string; we narrow here but keep room for bridge additions).
export const resolvedViaSchema = z.union([
  z.literal("slack"),
  z.literal("sms"),
  z.literal("email"),
  z.literal("telegram"),
  // TODO: enumerate the full set once the bridge notification channels
  // stabilize (migration_plan.md §7.3). Until then, the union above
  // covers the common cases; add literals as new channels ship.
]);

export const approvalResolvedExternalSchema = z.object({
  type: z.literal("approval.resolved_external"),
  // Convex approval document id (string form on the wire; the HTTP action
  // casts to Id<"approvals"> after lookup).
  approvalId: z.string().min(1),
  decision: externalDecisionSchema,
  // The resolving user's identity as the bridge sees it — a Slack user id,
  // phone number, or Clerk user id. Convex stores this in `resolvedBy` and
  // in the `approvalActions` audit row.
  userId: z.string().min(1),
  resolvedVia: resolvedViaSchema,
  // Free-form note / reason captured on the out-of-band UI. Stored as the
  // approvalAction row's comment.
  resolution: z.string().optional(),
  // Short one-shot confirmation code the bridge presented to the user
  // (SMS flow). Stored for audit; never echoed back.
  confirmationCode: z.string().optional(),
  // ISO-8601 timestamp. Bridge-provided; Convex uses Date.now() for the
  // canonical `resolvedAt`, so this is audit-only.
  resolvedAt: z.string().datetime().optional(),
});

export type ApprovalResolvedExternalEvent = z.infer<
  typeof approvalResolvedExternalSchema
>;
export type ExternalDecision = z.infer<typeof externalDecisionSchema>;
export type ResolvedVia = z.infer<typeof resolvedViaSchema>;
