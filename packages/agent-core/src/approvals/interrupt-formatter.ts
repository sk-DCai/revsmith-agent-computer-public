// Phase 09 — interrupt formatter (display-safe approval copy).
//
// Canonical owner of the §13 approval-card copy templates (the former
// `apps/web/src/workflows/_lib/tools/approvalCopy.ts::buildApprovalCopy`,
// which now re-points here as `formatApprovalCopy`).
// Pure functions only — no Convex / fetch / React / Workflow runtime.
//
// String templates mirror `docs/expected-behavior.md` §13 (Copy
// appendix) so the trust loop reads in plain English instead of
// internal tool names. UI cards consume the `ApprovalCopy` shape from
// `agent-ui` (Chunk 5 wires the re-export).

import { z } from "zod";
import { GrantableApprovalCategorySchema } from "./category.js";

export type ApprovalCopyCategory = z.infer<
  typeof GrantableApprovalCategorySchema
>;

interface FileWriteCopyInput {
  readonly category: "file_write";
  readonly employeeName: string;
  readonly folder: string;
  readonly fileCount: number;
  readonly kind?: string;
}

interface FileDeleteCopyInput {
  readonly category: "file_delete";
  readonly employeeName: string;
  readonly folder: string;
  readonly fileCount: number;
}

interface FolderAccessCopyInput {
  readonly category: "folder_access";
  readonly employeeName: string;
  readonly path: string;
}

interface ShellCommandCopyInput {
  readonly category: "shell_command";
  readonly employeeName: string;
  readonly folder: string;
  readonly reason: string;
}

interface DependencyInstallCopyInput {
  readonly category: "dependency_install";
  readonly employeeName: string;
  readonly packageList: ReadonlyArray<string>;
  readonly reason: string;
}

interface SaasWriteCopyInput {
  readonly category: "saas_write";
  readonly employeeName: string;
  readonly action: string;
  readonly service: string;
  readonly account: string;
}

export type ApprovalCopyInput =
  | FileWriteCopyInput
  | FileDeleteCopyInput
  | FolderAccessCopyInput
  | ShellCommandCopyInput
  | DependencyInstallCopyInput
  | SaasWriteCopyInput;

export interface ApprovalCopy {
  readonly title: string;
  readonly body?: string;
  readonly showDetailLabel?: string;
}

const DEFAULT_PERSONA = "Sara";

export function formatApprovalCopy(input: ApprovalCopyInput): ApprovalCopy {
  switch (input.category) {
    case "file_write":
      return buildFileWriteCopy(input);
    case "file_delete":
      return buildFileDeleteCopy(input);
    case "folder_access":
      return buildFolderAccessCopy(input);
    case "shell_command":
      return buildShellCommandCopy(input);
    case "dependency_install":
      return buildDependencyInstallCopy(input);
    case "saas_write":
      return buildSaasWriteCopy(input);
  }
}

function buildFileWriteCopy(input: FileWriteCopyInput): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const folder = substituteHome(input.folder.trim());
  const count = Math.max(0, Math.trunc(input.fileCount));
  const kindPrefix = normalizeKindPrefix(input.kind);
  const noun = count === 1 ? "file" : "files";
  return {
    title: `${persona} wants to edit ${count} ${kindPrefix}${noun} in ${folder}.`,
  };
}

function buildFileDeleteCopy(input: FileDeleteCopyInput): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const folder = substituteHome(input.folder.trim());
  const count = Math.max(0, Math.trunc(input.fileCount));
  const noun = count === 1 ? "file" : "files";
  return {
    title: `${persona} wants to delete ${count} ${noun} in ${folder}.`,
  };
}

function buildFolderAccessCopy(input: FolderAccessCopyInput): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const path = substituteHome(input.path.trim());
  return {
    title: `${persona} needs access to ${path} to finish this.`,
  };
}

function buildShellCommandCopy(input: ShellCommandCopyInput): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const folder = substituteHome(input.folder.trim());
  const reason = ensureTerminalPeriod(input.reason.trim());
  return {
    title: `${persona} wants to run a command in ${folder}.`,
    body: `Reason: ${reason}`,
    showDetailLabel: "Show command",
  };
}

function buildDependencyInstallCopy(
  input: DependencyInstallCopyInput,
): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const pkgList = formatPackageList(input.packageList);
  const reason = input.reason.trim();
  return {
    title: `${persona} needs to install ${pkgList} to ${reason}.`,
    showDetailLabel: "Show packages",
  };
}

function buildSaasWriteCopy(input: SaasWriteCopyInput): ApprovalCopy {
  const persona = personaOf(input.employeeName);
  const action = input.action.trim();
  const service = input.service.trim();
  const account = input.account.trim();
  return {
    title: `${persona} wants to ${action} from your ${service} account (${account}).`,
  };
}

function ensureTerminalPeriod(value: string): string {
  if (value.length === 0) return value;
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

function personaOf(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_PERSONA;
}

export function substituteHome(path: string): string {
  const macMatch = /^\/Users\/[^/]+(\/.*)?$/.exec(path);
  if (macMatch !== null) {
    return `~${macMatch[1] ?? ""}`;
  }
  const linuxMatch = /^\/home\/[^/]+(\/.*)?$/.exec(path);
  if (linuxMatch !== null) {
    return `~${linuxMatch[1] ?? ""}`;
  }
  return path;
}

function normalizeKindPrefix(kind: string | undefined): string {
  if (kind === undefined) return "";
  const trimmed = kind.trim();
  if (trimmed.length === 0) return "";
  return `${trimmed} `;
}

function formatPackageList(packages: ReadonlyArray<string>): string {
  const cleaned = packages
    .map((pkg) => pkg.trim())
    .filter((pkg) => pkg.length > 0);
  if (cleaned.length === 0) return "the requested packages";
  if (cleaned.length === 1) return cleaned[0] ?? "";
  if (cleaned.length === 2) return `${cleaned[0]} and ${cleaned[1]}`;
  const head = cleaned.slice(0, -1).join(", ");
  const tail = cleaned[cleaned.length - 1];
  return `${head}, and ${tail}`;
}
