// Legacy tool result shapes — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/result.ts` per
// `docs/contracts/deletion-inventory.md` row 20 (tool-types → agent-harness +
// capability-protocol). The `@revsmith/tool-types` package is deleted in M2-c,
// so its remaining consumer surface — the harness's `legacy-runtime` runner +
// the `runtime-tool-adapter` the live registries build on — owns these shapes
// directly here. This is the single source of truth; nothing re-exports it from
// the deleted package.

export type ErrorCode =
  | "not_found"
  | "already_exists"
  | "permission_denied"
  | "validation"
  | "old_text_not_found"
  | "old_text_ambiguous"
  | "file_changed"
  | "timeout"
  | "aborted"
  | "external"
  | "internal";

export interface ToolError {
  code: ErrorCode;
  message: string;
  hint?: string;
  userMessage?: string;
  userInstruction?: string;
  details?: Record<string, unknown>;
}

export type TruncationReason = "size" | "lines" | "matches" | "timeout";

export interface TruncationInfo {
  reason: TruncationReason;
  shown: number;
  total?: number;
  continuation: string;
}

export type ResultRefKind =
  | "shell_stdout"
  | "shell_stderr"
  | "command_log"
  | "file_read"
  | "grep_result"
  | "glob_result"
  | "saas_response"
  | "generated_file"
  | "tool_metadata";

export interface ResultRef {
  ref: string;
  kind?: ResultRefKind;
  title?: string;
  summary?: string;
  contentType?: string;
  byteLength?: number;
  truncated?: boolean;
  createdAt?: number;
  expiresAt?: number;
}

export interface ResultRefCreateInput {
  kind: ResultRefKind;
  title?: string;
  summary?: string;
  content: string | Uint8Array;
  contentType?: string;
  truncated?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ResultRefStore {
  create(input: ResultRefCreateInput): Promise<ResultRef>;
}

export interface ResultReadInput {
  ref: string | ResultRef;
  mode?: "summary" | "head" | "tail" | "full";
  offsetBytes?: number;
  maxBytes?: number;
  encoding?: "utf8" | "base64";
}

export interface ResultReadOutput {
  ref: ResultRef;
  mode?: "summary" | "head" | "tail" | "full";
  content: string;
  encoding: "utf8" | "base64";
  offsetBytes: number;
  bytesRead: number;
  byteLength?: number;
  truncated: boolean;
  nextOffsetBytes?: number;
}

export type ResultShape<T> =
  | { ok: true; data: T; truncation?: TruncationInfo }
  | { ok: false; error: ToolError; partial?: Partial<T> };

export function ok<T>(data: T, truncation?: TruncationInfo): ResultShape<T> {
  return truncation ? { ok: true, data, truncation } : { ok: true, data };
}

export function err<T>(error: ToolError, partial?: Partial<T>): ResultShape<T> {
  return partial ? { ok: false, error, partial } : { ok: false, error };
}
