// Phase 09 — approval audit recorder.
//
// `recordApprovalAudit` is the single entry point the engine + resume
// command use to durably record an approval lifecycle transition.
//
// Per DP-09-d:
//   - LOW/MEDIUM transitions rely on existing
//     `approval.requested`/`approval.resolved` projection rows. The
//     audit port is NOT called.
//   - HIGH/CRITICAL transitions PLUS the destructive / external-side-
//     effect categories defined by `MUTATION_CATEGORIES` ALWAYS write a
//     dedicated audit row.
//
// The port impl is responsible for idempotency on
// `(orgId, interruptId, eventType)` — typically by calling the existing
// Convex `audit.internalRecord` mutation with a stable id.

import {
  isHighRisk,
  type RiskLevel,
} from "./risk-level.js";
import {
  type ApprovalCategory,
  MUTATION_CATEGORIES,
} from "./category.js";
import type {
  ApprovalAuditEvent,
  ApprovalAuditEventType,
  ApprovalAuditPort,
} from "./audit-port.js";

export interface RecordApprovalAuditArgs {
  readonly port: ApprovalAuditPort;
  readonly eventType: ApprovalAuditEventType;
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId?: string;
  readonly taskId?: string;
  readonly interruptId: string;
  readonly approvalId?: string;
  readonly grantId?: string;
  readonly actorId?: string;
  readonly actorRole?: string;
  readonly category: ApprovalCategory;
  readonly riskLevel: RiskLevel;
  readonly decision?: ApprovalAuditEvent["decision"];
  readonly reason?: string;
  readonly createdAt?: number;
}

export interface RecordApprovalAuditOutcome {
  readonly recorded: boolean;
}

/**
 * Decide whether the lifecycle transition warrants a dedicated audit
 * row, then record it. Returns `recorded: false` when the rules say
 * the existing projection rows are sufficient.
 */
export async function recordApprovalAudit(
  args: RecordApprovalAuditArgs,
): Promise<RecordApprovalAuditOutcome> {
  if (!shouldAudit(args.category, args.riskLevel)) {
    return { recorded: false };
  }
  const event: ApprovalAuditEvent = {
    eventType: args.eventType,
    orgId: args.orgId,
    employeeId: args.employeeId,
    ...(args.conversationId !== undefined
      ? { conversationId: args.conversationId }
      : {}),
    ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
    interruptId: args.interruptId,
    ...(args.approvalId !== undefined ? { approvalId: args.approvalId } : {}),
    ...(args.grantId !== undefined ? { grantId: args.grantId } : {}),
    ...(args.actorId !== undefined ? { actorId: args.actorId } : {}),
    ...(args.actorRole !== undefined ? { actorRole: args.actorRole } : {}),
    category: args.category,
    riskLevel: args.riskLevel,
    ...(args.decision !== undefined ? { decision: args.decision } : {}),
    ...(args.reason !== undefined ? { reason: args.reason } : {}),
    createdAt: args.createdAt ?? Date.now(),
  };
  await args.port.record(event);
  return { recorded: true };
}

export function shouldAudit(
  category: ApprovalCategory,
  riskLevel: RiskLevel,
): boolean {
  return isHighRisk(riskLevel) || MUTATION_CATEGORIES.has(category);
}
