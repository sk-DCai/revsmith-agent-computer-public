// Legacy tool file/process operations — agent-harness canonical home
// (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/operations.ts` per
// `docs/contracts/deletion-inventory.md` row 20. The `@revsmith/tool-types`
// package is deleted in M2-c; the `FileOperations`/`ProcessOperations` shapes
// the legacy runner + adapter consume live here now.

import type { ResultRef } from "./result.js";

export interface FileStat {
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
  sha256: string;
}

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  mtimeMs?: number;
}

export interface GrepMatch {
  path: string;
  line: number;
  text: string;
  before?: string[];
  after?: string[];
}

export interface GrepResult {
  matches: GrepMatch[];
  counts?: Array<{ path: string; count: number }>;
  totalMatches: number;
  filesScanned: number;
  truncated: boolean;
}

export interface GrepOptions {
  pattern: string;
  path?: string;
  glob?: string;
  caseSensitive?: boolean;
  multiline?: boolean;
  outputMode?: "content" | "files_with_matches" | "count";
  context?: number;
  before?: number;
  after?: number;
  limit?: number;
  offset?: number;
}

export type AccessMode = "read" | "write";

export interface FileReadRangeOptions {
  offsetBytes?: number;
  maxBytes: number;
}

export interface FileReadRangeResult {
  bytes: Uint8Array;
  offsetBytes: number;
  bytesRead: number;
  size?: number;
  truncated: boolean;
}

/**
 * File-system operations available to tools.
 *
 * Sandbox/security contract: implementations MUST refuse paths that, after
 * symlink resolution, escape `/workspace`. Path traversal (`..`), symlink
 * escape, and absolute paths outside the workspace root are validation errors
 * and must throw a coded `validation` (or equivalent) error before any I/O.
 */
export interface FileOperations {
  read(path: string): Promise<Uint8Array>;
  readRange?(path: string, opts: FileReadRangeOptions): Promise<FileReadRangeResult>;
  write(path: string, content: string | Uint8Array): Promise<void>;
  access(path: string, mode?: AccessMode): Promise<void>;
  stat(path: string): Promise<FileStat>;
  list(path: string, opts?: { recursive?: boolean; limit?: number }): Promise<DirEntry[]>;
  glob(pattern: string, opts?: { cwd?: string; limit?: number }): Promise<string[]>;
  grep(opts: GrepOptions): Promise<GrepResult>;
  remove(path: string, opts?: { recursive?: boolean }): Promise<void>;
  mkdir(path: string, opts?: { recursive?: boolean }): Promise<void>;
  /**
   * Move/rename a file or directory.
   *
   * When `opts.overwrite !== true` and the destination already exists,
   * implementations MUST throw a coded error with `code: "already_exists"`.
   * When `opts.overwrite === true`, the destination is replaced atomically
   * where possible.
   */
  move(from: string, to: string, opts?: { overwrite?: boolean }): Promise<void>;
  detectMimeType?(path: string): Promise<string | null>;
}

export interface ProcessHandle {
  id: string;
  sessionId: string;
  logPath: string;
}

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  logRef?: ResultRef;
  resultRefs?: ResultRef[];
}

export interface PythonInstalledPackage {
  spec: string;
  name?: string;
  version?: string;
}

export type PythonInstallStatus = "success" | "failed" | "timeout" | "aborted";

export interface PythonInstallInput {
  packages: string[];
  reason?: string;
  pythonVersion?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface PythonInstallResult {
  packages: PythonInstalledPackage[];
  status: PythonInstallStatus;
  durationMs: number;
  environmentPath?: string;
  verifiedPythonVersion?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  aborted?: boolean;
  logRef?: ResultRef;
  resultRefs?: ResultRef[];
}

export interface ProcessOperations {
  exec(command: string, opts: ExecOptions): Promise<ExecResult>;
  installPythonPackages?(input: PythonInstallInput): Promise<PythonInstallResult>;
  execBackground(
    command: string,
    opts: Omit<ExecOptions, "signal" | "timeoutMs"> & { timeoutMs?: number },
  ): Promise<ProcessHandle>;
  readBackgroundLogs(
    handle: { id: string },
    opts?: { tailBytes?: number; since?: number },
  ): Promise<{ stdout: string; stderr: string; running: boolean; exitCode?: number }>;
  killBackground(handle: { id: string }, signal?: "TERM" | "KILL"): Promise<void>;
}
