// Phase 09 — approval policy engine.
//
// The single risk/grant matcher / interrupt-raiser per
// `docs/contracts/approval-policy-contract.md`. Wraps `classifyRisk`,
// `derivedReuseKey`, `matchGrant`, the `WorkflowHookBridge`, and the
// `LeaseHookTokenSchema` brand into one pure-orchestration port.
//
// Decision tree:
//   1. classifyRisk → category + risk + audit + forceAlwaysInterrupt
//   2. if approvalRef === "none" or risk reason == "approval_ref_none"
//      → allow (no audit)
//   3. if input.missingConnection !== undefined → connection_required
//   4. derivedReuseKey + matchGrant → may yield grant
//      → if grant matches AND !forceAlwaysInterrupt → allow w/ grantId
//   5. raise interrupt (call `bridge.create`) → return interrupt
//      decision with the vendor `hookToken` brand.

import { redactToolArgsForDisplay } from "@revsmith/agent-harness";
import { LeaseHookTokenSchema } from "./lease-port.js";
import {
  type ApprovalDecision,
  type ApprovalPolicyEvaluateInput,
  type ApprovalPolicyPort,
} from "./approval-policy-port.js";
import { ApprovalRefSchema, classifyRisk } from "./risk-rules.js";
import { derivedReuseKey } from "./reuse-key.js";
import { matchGrant } from "./grant-matcher.js";
import { GrantIdSchema, type GrantPort } from "./grant-port.js";
import { isGrantable } from "./category.js";
import { formatApprovalCopy } from "./interrupt-formatter.js";
import type {
  ApprovalInterruptPayload,
} from "./interrupt-payload.js";
import type { WorkflowHookBridge } from "./workflow-hook-bridge.js";
import type { ApprovalAuditPort } from "./audit-port.js";
import { recordApprovalAudit } from "./audit.js";

export interface CreateApprovalPolicyArgs {
  readonly grantPort: GrantPort;
  readonly hookBridge: WorkflowHookBridge;
  readonly auditPort: ApprovalAuditPort;
  /**
   * Returns a stable interruptId for a given input. Engine passes this
   * to `bridge.create` and inserts it into the interrupt payload so
   * projection rows are deterministic on retry.
   */
  readonly interruptIdFor: (input: ApprovalPolicyEvaluateInput) => string;
}

export function createApprovalPolicy(
  args: CreateApprovalPolicyArgs,
): ApprovalPolicyPort {
  return {
    async evaluate(input) {
      const approvalRef = ApprovalRefSchema.safeParse(input.approvalRef);
      if (!approvalRef.success) {
        // Unknown approvalRef — fail closed: deny.
        return {
          kind: "deny",
          category: "task_create",
          riskLevel: "low",
          reasonCode: "approval_ref_none",
          reason: "unknown_approval_ref",
        };
      }

      // 1) Risk classification.
      const risk = classifyRisk({
        toolName: input.toolName,
        actionType: input.actionType,
        approvalRef: approvalRef.data,
        validatedArgs: input.validatedArgs,
        ...(input.runtimeLocation !== undefined
          ? { runtimeLocation: input.runtimeLocation }
          : {}),
        ...(input.workspaceGrantId !== undefined
          ? { workspaceGrantId: input.workspaceGrantId }
          : {}),
      });

      // 2) approvalRef === "none" → always allow.
      if (risk.reasonCode === "approval_ref_none") {
        return {
          kind: "allow",
          category: risk.category,
          riskLevel: risk.riskLevel,
          reasonCode: risk.reasonCode,
        };
      }

      // 3) Missing SaaS connection short-circuits to connection_required.
      if (input.missingConnection !== undefined) {
        return {
          kind: "connection_required",
          category: risk.category,
          riskLevel: risk.riskLevel,
          reasonCode: risk.reasonCode,
          appSlug: input.missingConnection.appSlug,
          requiredScopes: input.missingConnection.requiredScopes,
        };
      }

      // 4) Grant lookup (only for grantable categories AND when the
      //    risk is not flagged forceAlwaysInterrupt).
      if (
        isGrantable(risk.category) &&
        !risk.forceAlwaysInterrupt
      ) {
        const reuseKey = derivedReuseKey({
          toolName: input.toolName,
          actionType: input.actionType,
          input: input.validatedArgs,
          ...(input.workspaceGrantId !== undefined
            ? { workspaceGrantId: input.workspaceGrantId }
            : {}),
        });
        const grant = await matchGrant(args.grantPort, {
          orgId: input.orgId,
          employeeId: input.employeeId,
          toolName: input.toolName,
          actionType: input.actionType,
          ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
          ...(input.planId !== undefined ? { planId: input.planId } : {}),
          ...(reuseKey !== undefined ? { reuseKey } : {}),
        });
        if (grant !== null) {
          return {
            kind: "allow",
            category: risk.category,
            riskLevel: risk.riskLevel,
            reasonCode: risk.reasonCode,
            grantId: GrantIdSchema.parse(grant.grantId),
            specificity: grant.specificity,
          };
        }
      }

      // 5) Raise an interrupt.
      const interruptId = args.interruptIdFor(input);
      const copy = buildCopyFromInput(input, risk.category);
      const payload: ApprovalInterruptPayload = {
        interruptId,
        intent: input.intent.slice(0, 256),
        category: risk.category,
        riskLevel: risk.riskLevel,
        actionType: input.actionType.slice(0, 128),
        toolName: input.toolName.slice(0, 64),
        displayArgs: redactDisplayArgs(input.validatedArgs),
        ...(copy.title.length > 0 ? { copyHeadline: copy.title } : {}),
        ...(copy.body !== undefined && copy.body.length > 0
          ? { copyDetail: copy.body }
          : {}),
      };

      const created = await args.hookBridge.create({
        orgId: input.orgId,
        kind: "approval",
        interruptId,
        payload,
      });
      if (!created.ok) {
        // Hook creation failure (validation OR vendor) blocks this
        // tool call. Per `approval-policy-contract.md`, we surface as
        // a typed `deny` with a `bridge_<kind>:` prefix so the caller
        // can distinguish "user said no" from "infra blocked the
        // approval flow" via the reason string. UI should present
        // this as a transient infra error, not a denied action.
        return {
          kind: "deny",
          category: risk.category,
          riskLevel: risk.riskLevel,
          reasonCode: risk.reasonCode,
          reason: `bridge_${created.error.kind}:${created.error.message}`,
        };
      }

      try {
        await recordApprovalAudit({
          port: args.auditPort,
          eventType: "approval.requested",
          orgId: input.orgId,
          employeeId: input.employeeId,
          ...(input.conversationId !== undefined
            ? { conversationId: input.conversationId }
            : {}),
          ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
          interruptId,
          category: risk.category,
          riskLevel: risk.riskLevel,
        });
      } catch (cause) {
        return {
          kind: "deny",
          category: risk.category,
          riskLevel: risk.riskLevel,
          reasonCode: risk.reasonCode,
          reason: `audit_error:${
            cause instanceof Error ? cause.message.slice(0, 256) : "audit_write_failed"
          }`,
        };
      }

      return {
        kind: "interrupt",
        category: risk.category,
        riskLevel: risk.riskLevel,
        reasonCode: risk.reasonCode,
        hookToken: LeaseHookTokenSchema.parse(created.value.hookToken),
        payload,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function buildCopyFromInput(
  input: ApprovalPolicyEvaluateInput,
  category: ApprovalDecision["category"],
): { title: string; body?: string } {
  const employeeName = input.employeeName ?? "";
  switch (category) {
    case "file_write":
      return formatApprovalCopy({
        category: "file_write",
        employeeName,
        folder: input.folder ?? "this folder",
        fileCount: input.fileCount ?? 1,
        ...(input.fileKind !== undefined ? { kind: input.fileKind } : {}),
      });
    case "file_delete":
      return formatApprovalCopy({
        category: "file_delete",
        employeeName,
        folder: input.folder ?? "this folder",
        fileCount: input.fileCount ?? 1,
      });
    case "folder_access":
      return formatApprovalCopy({
        category: "folder_access",
        employeeName,
        path: input.path ?? "the requested folder",
      });
    case "shell_command":
      return formatApprovalCopy({
        category: "shell_command",
        employeeName,
        folder: input.folder ?? "this folder",
        reason: input.reason ?? "run a script",
      });
    case "dependency_install":
      return formatApprovalCopy({
        category: "dependency_install",
        employeeName,
        packageList: input.packageList ?? [],
        reason: input.reason ?? "complete this task",
      });
    case "saas_write":
      return formatApprovalCopy({
        category: "saas_write",
        employeeName,
        action: input.saasAction ?? "complete this action",
        service: input.saasService ?? "this app",
        account: input.saasAccount ?? "your account",
      });
    default:
      // memory_write / artifact_promote / task_create — engine-only
      // categories don't have a §13 template. UI shows the bare intent.
      return { title: input.intent };
  }
}

// Engine-side redactor — delegates to the harness `redactToolArgsForDisplay`.
// agent-core already depends on agent-harness for hook + envelope APIs, so
// pulling in the redactor here is in-bounds.
function redactDisplayArgs(value: unknown): unknown {
  return redactToolArgsForDisplay(value);
}
