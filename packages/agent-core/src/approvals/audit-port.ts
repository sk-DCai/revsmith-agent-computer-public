// Phase 09 — approval audit port.
//
// Per DP-09-d: HIGH/CRITICAL approval lifecycle transitions also write a
// dedicated audit row. LOW/MEDIUM transitions rely on the existing
// `approval.requested` / `approval.resolved` projection rows that the
// Phase 08 `mapApprovalOrInterruptEvent` mapper already emits.
//
// The port is the typed seam between agent-core and Convex `audit`
// mutations — implementations live outside agent-core.

import { z } from "zod";
import { ApprovalCategorySchema } from "./category.js";
import { RiskLevelSchema } from "./risk-level.js";
import { ApprovalDecisionKindSchema } from "./approval-policy-port.js";

export const ApprovalAuditEventTypeSchema = z.enum([
  "approval.requested",
  "approval.resolved",
  "approval.denied",
  "approval.expired",
  "approval.granted",
]);
export type ApprovalAuditEventType = z.infer<
  typeof ApprovalAuditEventTypeSchema
>;

export const ApprovalAuditEventSchema = z
  .object({
    eventType: ApprovalAuditEventTypeSchema,
    orgId: z.string().min(1).max(128),
    employeeId: z.string().min(1).max(128),
    conversationId: z.string().min(1).max(128).optional(),
    taskId: z.string().min(1).max(128).optional(),
    interruptId: z.string().min(1).max(128),
    approvalId: z.string().min(1).max(128).optional(),
    grantId: z.string().min(1).max(128).optional(),
    actorId: z.string().min(1).max(128).optional(),
    actorRole: z.string().min(1).max(64).optional(),
    category: ApprovalCategorySchema,
    riskLevel: RiskLevelSchema,
    decision: ApprovalDecisionKindSchema.optional(),
    reason: z.string().max(800).optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type ApprovalAuditEvent = z.infer<typeof ApprovalAuditEventSchema>;

/**
 * ApprovalAuditPort — durable audit writer.
 *
 * `record(event)` is the single entry point. The implementation
 * decides whether to write a Convex `audit` row or fold into a
 * higher-level audit projection. Writes must be idempotent on
 * `(orgId, interruptId, eventType)`.
 *
 * High-risk-only routing is the CALLER's job — `recordApprovalAudit`
 * (in `audit.ts`) decides whether to call `port.record` based on the
 * `riskLevel` and `category`.
 */
export interface ApprovalAuditPort {
  record(event: ApprovalAuditEvent): Promise<void>;
}
