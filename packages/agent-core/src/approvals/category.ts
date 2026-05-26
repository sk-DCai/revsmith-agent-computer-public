// Phase 09 — approval category enum.
//
// Six categories that produce reusable Convex `approvalGrants` rows
// (`packages/convex/convex/approvalGrants.ts::grantCategoryValidator`):
//   - file_write, file_delete, folder_access,
//     shell_command, dependency_install, saas_write
//
// Three engine-only categories that emit interrupts but never write a
// reusable grant (per docs/expected-behavior.md §7 reuse rules and Phase 09
// DP-09-f):
//   - memory_write, artifact_promote, task_create
//
// `MUTATION_CATEGORIES` is the closed set of high-risk destructive /
// external-side-effect categories that always demand auditing per
// docs/contracts/approval-policy-contract.md.

import { z } from "zod";

export const GrantableApprovalCategorySchema = z.enum([
  "file_write",
  "file_delete",
  "folder_access",
  "shell_command",
  "dependency_install",
  "saas_write",
]);

export type GrantableApprovalCategory = z.infer<
  typeof GrantableApprovalCategorySchema
>;

export const ApprovalCategorySchema = z.enum([
  "file_write",
  "file_delete",
  "folder_access",
  "shell_command",
  "dependency_install",
  "saas_write",
  "memory_write",
  "artifact_promote",
  "task_create",
]);

export type ApprovalCategory = z.infer<typeof ApprovalCategorySchema>;

export const GRANTABLE_CATEGORIES: ReadonlySet<ApprovalCategory> = new Set<
  ApprovalCategory
>([
  "file_write",
  "file_delete",
  "folder_access",
  "shell_command",
  "dependency_install",
  "saas_write",
]);

// Categories that write a Convex audit row even on a successful auto-allow
// (HIGH/CRITICAL outcomes). Matches expected-behavior §7: deletes and SaaS
// writes always log; shell/install/file-mutate at HIGH/CRITICAL risk also log.
export const MUTATION_CATEGORIES: ReadonlySet<ApprovalCategory> = new Set<
  ApprovalCategory
>([
  "file_write",
  "file_delete",
  "shell_command",
  "dependency_install",
  "saas_write",
  "memory_write",
  "artifact_promote",
]);

export function isGrantable(
  category: ApprovalCategory,
): category is GrantableApprovalCategory {
  return GRANTABLE_CATEGORIES.has(category);
}
