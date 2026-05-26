// Phase 09 — lease port.
//
// Typed interface over the Convex gated-tool-request state machine in
// `packages/convex/convex/approvals.ts`:
//   - `internalBeginGatedToolRequest`
//   - `internalClaimGatedToolRequest`
//   - `internalApproveGatedToolRequest`
//   - `internalCompleteGatedToolRequest`
//   - `internalDenyGatedToolRequest`
//   - `internalVerifyGatedToolLease`
//
// The lease port is the durable, idempotency-keyed gate every gated
// tool call passes through. Engine consumers do not call Convex
// directly — they call this port and the boundary adapter (outside
// agent-core) wraps the typed request in a `ctx.runMutation` /
// `ctx.runQuery`.

import { z } from "zod";
import { GrantableApprovalCategorySchema } from "./category.js";
import {
  ApprovalIdSchema,
  type ApprovalId,
  type GrantId,
} from "./grant-port.js";
import { RiskLevelSchema } from "./risk-level.js";

export const LocalDecisionSchema = z.enum(["allow", "ask", "deny"]);
export type LocalDecision = z.infer<typeof LocalDecisionSchema>;

export const LeaseHookTokenSchema = z
  .string()
  .min(1)
  .max(256)
  .brand<"LeaseHookToken">();
export type LeaseHookToken = z.infer<typeof LeaseHookTokenSchema>;

export const LeaseTokenSchema = z
  .string()
  .min(1)
  .max(256)
  .brand<"LeaseToken">();
export type LeaseToken = z.infer<typeof LeaseTokenSchema>;

export const IdempotencyKeySchema = z
  .string()
  .min(1)
  .max(256)
  .brand<"IdempotencyKey">();
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

// ---------------------------------------------------------------------------
// Begin
// ---------------------------------------------------------------------------

export const LeaseBeginRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    employeeId: z.string().min(1).max(128),
    conversationId: z.string().min(1).max(128).optional(),
    taskId: z.string().min(1).max(128).optional(),
    toolName: z.string().min(1).max(64),
    actionType: z.string().min(1).max(128),
    intent: z.string().min(1).max(256),
    riskLevel: RiskLevelSchema,
    // Display-safe, redacted summary only. Raw execution args stay in
    // local execution state and are linked by `argsHash`.
    displayArgs: z.string().max(2000),
    category: GrantableApprovalCategorySchema.optional(),
    commandFamily: z.string().min(1).max(64).optional(),
    groupingKey: z.string().min(1).max(256).optional(),
    argsHash: z.string().min(1).max(128),
    idempotencyKey: IdempotencyKeySchema,
    hookToken: LeaseHookTokenSchema,
    localDecision: LocalDecisionSchema.optional(),
    localReason: z.string().min(1).max(512).optional(),
    preapprovedByApprovalId: ApprovalIdSchema.optional(),
  })
  .strict();
export type LeaseBeginRequest = z.infer<typeof LeaseBeginRequestSchema>;

export type LeaseBeginResult =
  | {
      readonly state: "approved";
      readonly idempotencyKey: IdempotencyKey;
      readonly grantId?: GrantId;
    }
  | {
      readonly state: "requires_approval";
      readonly idempotencyKey: IdempotencyKey;
      readonly approvalId: ApprovalId;
      readonly hookToken: LeaseHookToken;
    }
  | {
      readonly state: "already_succeeded";
      readonly idempotencyKey: IdempotencyKey;
      readonly result: unknown;
    }
  | {
      readonly state: "denied";
      readonly idempotencyKey: IdempotencyKey;
      readonly reason?: string;
    }
  | {
      readonly state: "failed";
      readonly idempotencyKey: IdempotencyKey;
      readonly error?: string;
    };

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

export const LeaseClaimRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    idempotencyKey: IdempotencyKeySchema,
    leaseMs: z.number().int().positive().max(60 * 60 * 1000),
  })
  .strict();
export type LeaseClaimRequest = z.infer<typeof LeaseClaimRequestSchema>;

export type LeaseClaimResult =
  | {
      readonly state: "claimed";
      readonly idempotencyKey: IdempotencyKey;
      readonly leaseToken: LeaseToken;
    }
  | {
      readonly state: "already_succeeded";
      readonly idempotencyKey: IdempotencyKey;
      readonly result: unknown;
    }
  | {
      readonly state:
        | "waiting_approval"
        | "running"
        | "denied"
        | "failed";
      readonly idempotencyKey: IdempotencyKey;
      readonly reason?: string;
    };

// ---------------------------------------------------------------------------
// Complete / Deny / Verify / Approve
// ---------------------------------------------------------------------------

export const LeaseCompleteRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    idempotencyKey: IdempotencyKeySchema,
    leaseToken: LeaseTokenSchema,
    result: z.unknown(),
  })
  .strict();
export type LeaseCompleteRequest = z.infer<typeof LeaseCompleteRequestSchema>;

export const LeaseDenyRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    idempotencyKey: IdempotencyKeySchema,
    reason: z.string().min(1).max(512).optional(),
  })
  .strict();
export type LeaseDenyRequest = z.infer<typeof LeaseDenyRequestSchema>;

export const LeaseVerifyRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    employeeId: z.string().min(1).max(128),
    conversationId: z.string().min(1).max(128).optional(),
    taskId: z.string().min(1).max(128).optional(),
    toolName: z.string().min(1).max(64),
    idempotencyKey: IdempotencyKeySchema,
    leaseToken: LeaseTokenSchema,
    argsSha256: z.string().min(1).max(128),
  })
  .strict();
export type LeaseVerifyRequest = z.infer<typeof LeaseVerifyRequestSchema>;

export type LeaseVerifyResult =
  | { readonly ok: true; readonly idempotencyKey: IdempotencyKey }
  | { readonly ok: false; readonly reason: string };

export const LeaseApproveRequestSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    idempotencyKey: IdempotencyKeySchema,
    approvalId: ApprovalIdSchema,
    hookToken: LeaseHookTokenSchema,
  })
  .strict();
export type LeaseApproveRequest = z.infer<typeof LeaseApproveRequestSchema>;

export type LeaseCompleteResult = { readonly ok: true; readonly result: unknown };
export type LeaseDenyResult = { readonly ok: true };
export type LeaseApproveResult = { readonly ok: true };

/**
 * LeasePort — the durable gated-tool state machine.
 *
 * Implementations:
 *   - `createInMemoryLeasePort()` for unit tests (this package).
 *   - Convex adapter in apps/agent-worker / apps/web — wraps the
 *     `internal*GatedToolRequest` mutations.
 */
export interface LeasePort {
  begin(request: LeaseBeginRequest): Promise<LeaseBeginResult>;
  claim(request: LeaseClaimRequest): Promise<LeaseClaimResult>;
  complete(request: LeaseCompleteRequest): Promise<LeaseCompleteResult>;
  deny(request: LeaseDenyRequest): Promise<LeaseDenyResult>;
  verify(request: LeaseVerifyRequest): Promise<LeaseVerifyResult>;
  approve(request: LeaseApproveRequest): Promise<LeaseApproveResult>;
}
