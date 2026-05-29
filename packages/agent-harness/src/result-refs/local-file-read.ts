// Local-file read-result shapes + parser for the result-ref read surface.
//
// Ported 1:1 from `apps/web/src/workflows/_lib/tools/localFile.ts`
// (Phase 16 Owner 1 cutover) so the surviving `apps/web` result-refs route can
// stop importing `@/workflows/_lib/**` and Lane 3 can delete `_lib`. This file
// is runtime-neutral: it imports no `workflow`, Electron, Next, or app paths.

export interface LocalFileStatResult {
  path: string;
  type?: string;
  size?: number;
  modifiedAt?: number;
  mtimeMs?: number;
  sha256?: string;
  hash?: string;
  contentType?: string;
  mimeType?: string;
}

export interface LocalFileReadResult extends LocalFileStatResult {
  contentBase64?: string;
  content?: string;
  encoding?: string;
  offsetBytes?: number;
  bytesRead?: number;
  truncated?: boolean;
}

/**
 * Construct a coded error carrying `code`/`retryable`, matching the bridge
 * dispatcher's error shape so callers can branch on `error.code`.
 */
export function makeCodedError(
  code: string,
  message: string,
  retryable = false,
): Error & { code: string; retryable: boolean } {
  return Object.assign(new Error(message), { code, retryable });
}

export function requireRecord(
  value: unknown,
  message: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw makeCodedError("internal", message);
  }
  return value as Record<string, unknown>;
}

export function requireString(value: unknown, message: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw makeCodedError("internal", message);
  }
  return value;
}

export function parseLocalFileReadResult(result: unknown): LocalFileReadResult {
  const record = requireRecord(result, "Local file read returned an invalid payload");
  return {
    ...record,
    path: requireString(record.path, "Local file read returned no path"),
  } as LocalFileReadResult;
}
