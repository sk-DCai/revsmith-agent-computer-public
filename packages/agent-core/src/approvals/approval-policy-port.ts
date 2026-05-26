// Phase 09 — `ApprovalPolicyPort` (the engine surface).
//
// This is the typed `evaluate` boundary every gated tool call goes
// through. It returns one of five outcomes per
// `docs/contracts/approval-policy-contract.md`:
//   - allow: caller may execute now.
//   - deny: caller must NOT execute; return typed denial result.
//   - interrupt: raise an interrupt (Workflow hook) and suspend.
//   - connection_required: request OAuth/app connection.
//   - edit_required: caller may revise validated args before resume.

import { z } from "zod";
import type { ApprovalCategory } from "./category.js";
import type { GrantId, GrantMatchSpecificity } from "./grant-port.js";
import type { ApprovalInterruptPayload } from "./interrupt-payload.js";
import type { LeaseHookToken } from "./lease-port.js";
import type { RiskLevel } from "./risk-level.js";
import type { RiskReasonCode } from "./risk-rules.js";

export const ApprovalDecisionKindSchema = z.enum([
  "allow",
  "deny",
  "interrupt",
  "connection_required",
  "edit_required",
]);
export type ApprovalDecisionKind = z.infer<typeof ApprovalDecisionKindSchema>;

export type ApprovalDecision =
  | {
      readonly kind: "allow";
      readonly category: ApprovalCategory;
      readonly riskLevel: RiskLevel;
      readonly reasonCode: RiskReasonCode;
      readonly grantId?: GrantId;
      readonly specificity?: GrantMatchSpecificity;
    }
  | {
      readonly kind: "deny";
      readonly category: ApprovalCategory;
      readonly riskLevel: RiskLevel;
      readonly reasonCode: RiskReasonCode;
      readonly reason: string;
    }
  | {
      readonly kind: "interrupt";
      readonly category: ApprovalCategory;
      readonly riskLevel: RiskLevel;
      readonly reasonCode: RiskReasonCode;
      readonly hookToken: LeaseHookToken;
      readonly payload: ApprovalInterruptPayload;
    }
  | {
      readonly kind: "connection_required";
      readonly category: ApprovalCategory;
      readonly riskLevel: RiskLevel;
      readonly reasonCode: RiskReasonCode;
      readonly appSlug: string;
      readonly requiredScopes: ReadonlyArray<string>;
    }
  | {
      readonly kind: "edit_required";
      readonly category: ApprovalCategory;
      readonly riskLevel: RiskLevel;
      readonly reasonCode: RiskReasonCode;
      readonly hint?: string;
    };

export interface ApprovalPolicyEvaluateInput {
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId?: string;
  readonly taskId?: string;
  readonly planId?: string;
  // Tool descriptor metadata.
  readonly toolName: string;
  readonly actionType: string;
  readonly approvalRef: string;
  readonly runtimeLocation?:
    | "workflow_step"
    | "desktop_agent_host"
    | "cloud_worker"
    | "composio"
    | "mcp"
    | "local_helper";
  readonly intent: string;
  readonly validatedArgs: unknown;
  readonly workspaceGrantId?: string;
  // Display-side context the formatter consumes.
  readonly employeeName?: string;
  readonly folder?: string;
  readonly fileCount?: number;
  readonly fileKind?: string;
  readonly path?: string;
  readonly reason?: string;
  readonly packageList?: ReadonlyArray<string>;
  readonly saasService?: string;
  readonly saasAccount?: string;
  readonly saasAction?: string;
  // Connection check — when the caller knows a Composio connection is
  // missing, it can short-circuit the engine to a typed
  // `connection_required` decision.
  readonly missingConnection?: {
    readonly appSlug: string;
    readonly requiredScopes: ReadonlyArray<string>;
  };
}

export interface ApprovalPolicyPort {
  evaluate(input: ApprovalPolicyEvaluateInput): Promise<ApprovalDecision>;
}
