// Phase 09 — reuse-key derivation.
//
// Ports `apps/web/src/workflows/_lib/tools/approvalGate.ts::
// trustedApprovalReuseKey` into agent-core so the engine, the Convex
// `_lib/permission.ts::resolvePermission` ranker, and the durable
// `approvalGrants` writer all agree on `(category, commandFamily,
// groupingKey)` for the same input.
//
// IMPORTANT: this is the SAME shape (and the same field names) consumed by
// the Convex `internalBeginGatedToolRequest` mutation and the Convex grant
// matcher. Do not rename or widen without coordinating with
// `packages/convex/convex/_lib/permission.ts`.
//
// Reuse rules (docs/expected-behavior.md §7 + this file's branches):
//   shell_command       → groupingKey = "command_family:<family>" except:
//                           grep/rg → "grep:<folder>"  (per-folder approval)
//                           python<n>  with explicit script.py
//                                   → "python_script:<path>[:<digest>]"
//   dependency_install  → groupingKey = "python:<sorted,packageNames>"
//   file_delete         → no groupingKey (always Allow once)
//   file_write          → groupingKey = "workspace_grant:<id>" or "folder:<path>"
//   folder_access       → groupingKey = "folder_path:<path>"
//   saas_write          → groupingKey = "<account>:<action>"

import { z } from "zod";
import { GrantableApprovalCategorySchema } from "./category.js";

export const ReuseKeySchema = z.object({
  category: GrantableApprovalCategorySchema,
  commandFamily: z.string().min(1).max(64).optional(),
  groupingKey: z.string().min(1).max(256).optional(),
});

export type ReuseKey = z.infer<typeof ReuseKeySchema>;

export interface DeriveReuseKeyInput {
  readonly toolName: string;
  readonly actionType: string;
  readonly input: unknown;
  readonly workspaceGrantId?: string;
}

/**
 * Derive a (category, commandFamily, groupingKey) tuple for a tool call.
 *
 * Returns `undefined` when the tool/action is not recognized as a known
 * grantable category — the engine treats this as "not reusable" and only
 * matches by bare scope.
 */
export function derivedReuseKey(
  input: DeriveReuseKeyInput,
): ReuseKey | undefined {
  const toolName = input.toolName.toLowerCase();
  const actionType = input.actionType.toLowerCase();
  const record = isPlainRecord(input.input) ? input.input : {};

  if (
    toolName === "bash" ||
    toolName === "shell_run" ||
    actionType === "bash" ||
    actionType === "local_shell.run"
  ) {
    return shellCommandReuseKey(record);
  }

  if (
    toolName === "python_install" ||
    actionType === "local_shell.python_install"
  ) {
    return dependencyInstallReuseKey(record);
  }

  if (isFileDeleteAction({ toolName, actionType })) {
    // file_delete intentionally has no groupingKey (per §7).
    return { category: "file_delete" };
  }

  if (isFileWriteAction({ toolName, actionType })) {
    return fileWriteReuseKey(record, input.workspaceGrantId);
  }

  if (isFolderAccessAction({ toolName, actionType })) {
    return folderAccessReuseKey(record);
  }

  if (isSaasWriteAction({ toolName, actionType }, record)) {
    return saasWriteReuseKey(record, { toolName, actionType });
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// per-category derivation
// ---------------------------------------------------------------------------

function shellCommandReuseKey(record: Record<string, unknown>): ReuseKey {
  const command = readStringField(record, "command") ?? "";
  const commandFamily = commandFamilyFromCommand(command);
  const folder =
    readStringField(record, "cwd") ?? readStringField(record, "folder") ?? "";

  let groupingKey: string | undefined = commandFamily
    ? `command_family:${commandFamily}`
    : undefined;

  if (commandFamily === "grep" || commandFamily === "rg") {
    groupingKey = `grep:${folder.length > 0 ? folder : "_default_"}`;
  } else if (commandFamily === "python" || commandFamily === "python3") {
    const scriptPath = extractPythonScriptPath(command);
    if (scriptPath !== null) {
      const scriptContent =
        readStringField(record, "scriptContent") ??
        readStringField(record, "scriptBody") ??
        "";
      const scriptDigest =
        scriptContent.length > 0 ? `:${hashString(scriptContent)}` : "";
      groupingKey = `python_script:${scriptPath}${scriptDigest}`;
    }
  }

  return {
    category: "shell_command",
    ...(commandFamily !== undefined ? { commandFamily } : {}),
    ...(groupingKey !== undefined ? { groupingKey } : {}),
  };
}

function dependencyInstallReuseKey(
  record: Record<string, unknown>,
): ReuseKey {
  const packages = Array.isArray(record["packages"])
    ? (record["packages"] as unknown[]).filter(
        (pkg): pkg is string => typeof pkg === "string",
      )
    : [];
  const packageKey = packages
    .map(packageNameFromSpec)
    .filter((name) => name.length > 0)
    .sort()
    .join(",");
  return {
    category: "dependency_install",
    commandFamily: "python",
    ...(packageKey.length > 0
      ? { groupingKey: `python:${packageKey}` }
      : {}),
  };
}

function fileWriteReuseKey(
  record: Record<string, unknown>,
  workspaceGrantId: string | undefined,
): ReuseKey {
  if (workspaceGrantId !== undefined && workspaceGrantId.length > 0) {
    return {
      category: "file_write",
      groupingKey: `workspace_grant:${workspaceGrantId}`,
    };
  }
  const { folder } = readFolderAndCount(record);
  if (folder.length > 0) {
    return { category: "file_write", groupingKey: `folder:${folder}` };
  }
  return { category: "file_write" };
}

function folderAccessReuseKey(record: Record<string, unknown>): ReuseKey {
  const path =
    readStringField(record, "path") ??
    readStringField(record, "folder") ??
    "";
  return {
    category: "folder_access",
    ...(path.length > 0 ? { groupingKey: `folder_path:${path}` } : {}),
  };
}

function saasWriteReuseKey(
  record: Record<string, unknown>,
  ctx: { toolName: string; actionType: string },
): ReuseKey {
  const action =
    readStringField(record, "action") ??
    readStringField(record, "actionName") ??
    ctx.actionType;
  const account =
    readStringField(record, "account") ??
    readStringField(record, "accountId") ??
    readStringField(record, "connectedAccountId") ??
    "";
  return {
    category: "saas_write",
    ...(account.length > 0 && action.length > 0
      ? { groupingKey: `${account}:${action}` }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// helpers (ported verbatim where possible from approvalGate.ts)
// ---------------------------------------------------------------------------

function isFileWriteAction(args: {
  toolName: string;
  actionType: string;
}): boolean {
  const candidates: ReadonlyArray<string> = [args.toolName, args.actionType];
  return candidates.some(
    (candidate) =>
      candidate === "write" ||
      candidate === "workspace_write" ||
      candidate === "local_file.write" ||
      candidate.endsWith("file_write") ||
      candidate.endsWith(".write"),
  );
}

function isFileDeleteAction(args: {
  toolName: string;
  actionType: string;
}): boolean {
  const candidates: ReadonlyArray<string> = [args.toolName, args.actionType];
  return candidates.some(
    (candidate) =>
      candidate === "delete" ||
      candidate === "workspace_delete" ||
      candidate === "local_file.delete" ||
      candidate.endsWith("file_delete") ||
      candidate.endsWith(".delete"),
  );
}

function isFolderAccessAction(args: {
  toolName: string;
  actionType: string;
}): boolean {
  const candidates: ReadonlyArray<string> = [args.toolName, args.actionType];
  return candidates.some(
    (candidate) =>
      candidate === "folder_access" ||
      candidate === "workspace_grant" ||
      candidate.endsWith("folder_access") ||
      candidate.endsWith("grant_folder"),
  );
}

function isSaasWriteAction(
  args: { toolName: string; actionType: string },
  record: Record<string, unknown>,
): boolean {
  const candidates: ReadonlyArray<string> = [args.toolName, args.actionType];
  if (
    candidates.some(
      (candidate) =>
        candidate.startsWith("composio") ||
        candidate.startsWith("saas") ||
        candidate.endsWith("_saas_write"),
    )
  ) {
    return true;
  }
  const toolkit = record["toolkit"];
  return typeof toolkit === "string" && toolkit.trim().length > 0;
}

function commandFamilyFromCommand(command: string): string | undefined {
  const trimmed = command.trim();
  if (trimmed.length === 0) return undefined;
  const firstToken = trimmed.split(/\s+/)[0];
  if (firstToken === undefined) return undefined;
  const last = firstToken.replaceAll("\\", "/").split("/").at(-1);
  return last !== undefined && last.length > 0 ? last.toLowerCase() : undefined;
}

function extractPythonScriptPath(command: string): string | null {
  const tokens = command.trim().split(/\s+/);
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token.startsWith("-")) {
      if (token === "-m" || token === "-c") return null;
      continue;
    }
    if (token.endsWith(".py")) return token;
    return null;
  }
  return null;
}

function packageNameFromSpec(spec: string): string {
  const match = /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(spec);
  if (match === null) return "";
  return match[0].toLowerCase().replace(/[-_.]+/g, "-");
}

function readFolderAndCount(record: Record<string, unknown>): {
  folder: string;
  fileCount: number;
} {
  const explicitFolder =
    readStringField(record, "folder") ??
    readStringField(record, "directory") ??
    readStringField(record, "workspaceLabel");
  const explicitCount = readNumberField(record, "fileCount");
  const pathList =
    readStringArrayField(record, "paths") ??
    readStringArrayField(record, "files") ??
    readStringArrayField(record, "fileList") ??
    null;
  if (pathList !== null && pathList.length > 0) {
    return {
      folder: explicitFolder ?? parentFolderOf(pathList[0] ?? ""),
      fileCount: explicitCount ?? pathList.length,
    };
  }
  const singlePath = readStringField(record, "path");
  if (singlePath !== undefined) {
    return {
      folder: explicitFolder ?? parentFolderOf(singlePath),
      fileCount: explicitCount ?? 1,
    };
  }
  return {
    folder: explicitFolder ?? "",
    fileCount: explicitCount ?? 1,
  };
}

function parentFolderOf(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  return normalized.slice(0, lastSlash);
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

function readNumberField(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringArrayField(
  record: Record<string, unknown>,
  key: string,
): string[] | null {
  const value = record[key];
  if (!Array.isArray(value)) return null;
  return value.filter((entry): entry is string => typeof entry === "string");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// FNV-1a 32-bit digest formatted as 8-char zero-padded hex.
// Matches `apps/web/src/workflows/_lib/tools/approvalGate.ts::hashString`
// byte-for-byte so the reuse-key groupingKey emitted by agent-core is
// identical to the legacy workflow path. Note: the shared
// `agent-core/src/shared/fnv1a32.ts` helper returns `(hash + 1)` as a
// positive integer for projection-queue seq use; the approval reuse-key
// path needs the unshifted hex form, so the algorithm is inlined here.
function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
