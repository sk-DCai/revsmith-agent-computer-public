// Phase 09 — risk rule classifier.
//
// Pure function over `(toolName, approvalRef, descriptor metadata,
// validatedArgs, ctx)`. Returns the canonical
// `(category, riskLevel, reasonCode, audit)` tuple consumed by
// `approval-policy.ts`.
//
// One classifier owns risk for shell, file, Composio, MCP, memory,
// artifact, and product-task creation per
// `docs/contracts/approval-policy-contract.md`. Per-tool-family
// classifiers are explicitly out of scope.

import { z } from "zod";
import {
  ApprovalCategorySchema,
  type ApprovalCategory,
  MUTATION_CATEGORIES,
} from "./category.js";
import { isHighRisk, RiskLevelSchema, type RiskLevel } from "./risk-level.js";

// `approvalRef` strings declared by Phase 06 capability descriptors:
//   "fs.write" | "fs.edit" | "shell.exec" | "mcp.call" | "composio.call"
//   | "none"
// Phase 09 extends the engine surface with engine-only refs the
// capabilities declare for memory / artifact / task tools.
export const ApprovalRefSchema = z.enum([
  "none",
  "fs.write",
  "fs.edit",
  "shell.exec",
  "mcp.call",
  "composio.call",
  "memory.write",
  "artifact.promote",
  "artifact.export",
  "artifact.share",
  "artifact.edit",
  "task.create",
]);

export type ApprovalRef = z.infer<typeof ApprovalRefSchema>;

export const ClassifyRiskInputSchema = z
  .object({
    toolName: z.string().min(1).max(64),
    actionType: z.string().min(1).max(128),
    approvalRef: ApprovalRefSchema,
    runtimeLocation: z
      .enum([
        "workflow_step",
        "desktop_agent_host",
        "cloud_worker",
        "composio",
        "mcp",
        "local_helper",
      ])
      .optional(),
    validatedArgs: z.unknown(),
    workspaceGrantId: z.string().min(1).max(128).optional(),
  })
  .strict();

export type ClassifyRiskInput = z.infer<typeof ClassifyRiskInputSchema>;

export const RiskReasonCodeSchema = z.enum([
  // file
  "file_write_default",
  "file_edit_default",
  "file_delete_default",
  "folder_access_default",
  // shell
  "shell_read_only",
  "shell_mutate_default",
  "shell_egress_required",
  "shell_dependency_install",
  // composio / mcp
  "saas_read_only",
  "saas_write_default",
  "saas_send_default",
  "saas_delete_default",
  "mcp_call_default",
  // engine-only
  "memory_write_default",
  "artifact_promote_default",
  "task_create_default",
  // catch-all for "no risk classification needed"
  "approval_ref_none",
]);

export type RiskReasonCode = z.infer<typeof RiskReasonCodeSchema>;

export interface RiskClassification {
  readonly category: ApprovalCategory;
  readonly riskLevel: RiskLevel;
  readonly reasonCode: RiskReasonCode;
  readonly audit: boolean;
  // True when the engine should still raise an interrupt even after a
  // matching grant is found (delete, network egress). Mirrors the
  // expected-behavior §7 "no Allow for this chat" rule.
  readonly forceAlwaysInterrupt: boolean;
}

const NO_RISK: RiskClassification = {
  category: "task_create",
  riskLevel: "low",
  reasonCode: "approval_ref_none",
  audit: false,
  forceAlwaysInterrupt: false,
};

/**
 * Classify a tool call into a category + risk level. Pure: no I/O, no
 * Convex lookups, no grant matching.
 */
export function classifyRisk(input: ClassifyRiskInput): RiskClassification {
  const { approvalRef, toolName, actionType } = input;

  if (approvalRef === "none") {
    return NO_RISK;
  }

  if (approvalRef === "fs.write" || approvalRef === "fs.edit") {
    return classifyFileMutation(input);
  }

  if (approvalRef === "shell.exec") {
    return classifyShellExec(input);
  }

  if (approvalRef === "mcp.call") {
    return finalize({
      category: "saas_write",
      riskLevel: "high",
      reasonCode: "mcp_call_default",
    });
  }

  if (approvalRef === "composio.call") {
    return classifyComposioCall(input);
  }

  if (approvalRef === "memory.write") {
    return finalize({
      category: "memory_write",
      riskLevel: "medium",
      reasonCode: "memory_write_default",
    });
  }

  if (
    approvalRef === "artifact.promote" ||
    approvalRef === "artifact.export" ||
    approvalRef === "artifact.share" ||
    approvalRef === "artifact.edit"
  ) {
    return finalize({
      category: "artifact_promote",
      riskLevel: "medium",
      reasonCode: "artifact_promote_default",
    });
  }

  // approvalRef === "task.create"
  void toolName;
  void actionType;
  return finalize({
    category: "task_create",
    riskLevel: "low",
    reasonCode: "task_create_default",
  });
}

// ---------------------------------------------------------------------------
// per-ref branches
// ---------------------------------------------------------------------------

function classifyFileMutation(input: ClassifyRiskInput): RiskClassification {
  const action = input.actionType.toLowerCase();
  const tool = input.toolName.toLowerCase();
  if (
    action === "delete" ||
    action === "workspace_delete" ||
    action === "local_file.delete" ||
    action.endsWith("file_delete") ||
    action.endsWith(".delete") ||
    tool === "delete" ||
    tool === "workspace_delete"
  ) {
    return finalize({
      category: "file_delete",
      riskLevel: "high",
      reasonCode: "file_delete_default",
      forceAlwaysInterrupt: true,
    });
  }
  if (
    action === "folder_access" ||
    action === "workspace_grant" ||
    action.endsWith("folder_access") ||
    action.endsWith("grant_folder")
  ) {
    return finalize({
      category: "folder_access",
      riskLevel: "medium",
      reasonCode: "folder_access_default",
    });
  }
  if (input.approvalRef === "fs.edit") {
    return finalize({
      category: "file_write",
      riskLevel: "medium",
      reasonCode: "file_edit_default",
    });
  }
  return finalize({
    category: "file_write",
    riskLevel: "medium",
    reasonCode: "file_write_default",
  });
}

function classifyShellExec(input: ClassifyRiskInput): RiskClassification {
  const record = isPlainRecord(input.validatedArgs)
    ? input.validatedArgs
    : {};
  const network = readStringField(record, "network");
  const isEgress = network === "egress";

  // Dependency install path — validated by Phase 06 `python_install` tool.
  if (
    input.toolName.toLowerCase() === "python_install" ||
    input.actionType.toLowerCase() === "local_shell.python_install"
  ) {
    return finalize({
      category: "dependency_install",
      riskLevel: "medium",
      reasonCode: "shell_dependency_install",
    });
  }

  // Read-only classification: explicit hint from the caller (Phase 06
  // command-policy.ts may classify a command as read-only and pass
  // `readOnly: true` through validatedArgs).
  if (record["readOnly"] === true && !isEgress) {
    return finalize({
      category: "shell_command",
      riskLevel: "low",
      reasonCode: "shell_read_only",
    });
  }

  if (isEgress) {
    return finalize({
      category: "shell_command",
      riskLevel: "high",
      reasonCode: "shell_egress_required",
      forceAlwaysInterrupt: true,
    });
  }

  return finalize({
    category: "shell_command",
    riskLevel: "medium",
    reasonCode: "shell_mutate_default",
  });
}

function classifyComposioCall(
  input: ClassifyRiskInput,
): RiskClassification {
  const record = isPlainRecord(input.validatedArgs)
    ? input.validatedArgs
    : {};
  // Caller should pass an explicit `intent` discriminator on the input;
  // Phase 12 is responsible for decomposing multi-execute. Phase 09 only
  // recognizes four intents.
  const intent = readStringField(record, "intent")?.toLowerCase() ?? "";
  if (intent === "read") {
    return finalize({
      category: "saas_write",
      riskLevel: "low",
      reasonCode: "saas_read_only",
    });
  }
  if (intent === "delete") {
    return finalize({
      category: "saas_write",
      riskLevel: "high",
      reasonCode: "saas_delete_default",
      forceAlwaysInterrupt: true,
    });
  }
  if (intent === "send") {
    return finalize({
      category: "saas_write",
      riskLevel: "high",
      reasonCode: "saas_send_default",
    });
  }
  // Default: SaaS write. Phase 12 may downshift to "read" for explicit
  // read-only Composio actions.
  return finalize({
    category: "saas_write",
    riskLevel: "medium",
    reasonCode: "saas_write_default",
  });
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

interface FinalizeArgs {
  readonly category: ApprovalCategory;
  readonly riskLevel: RiskLevel;
  readonly reasonCode: RiskReasonCode;
  readonly forceAlwaysInterrupt?: boolean;
}

function finalize(args: FinalizeArgs): RiskClassification {
  // Validate via the closed Zod enums so a typo in a branch surfaces as
  // a test failure rather than a silent miscategorization.
  const category = ApprovalCategorySchema.parse(args.category);
  const riskLevel = RiskLevelSchema.parse(args.riskLevel);
  const audit =
    isHighRisk(riskLevel) || MUTATION_CATEGORIES.has(category);
  return {
    category,
    riskLevel,
    reasonCode: args.reasonCode,
    audit,
    forceAlwaysInterrupt: args.forceAlwaysInterrupt === true,
  };
}

function readStringField(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
