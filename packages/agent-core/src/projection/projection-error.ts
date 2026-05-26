// Phase 08 Chunk 5: projection-pipeline error taxonomy (DP-08-c).
//
// `ProjectionError` is the single failure shape returned by every
// `ConvexProjectionWriter` method and by `flushProjectionQueue`. The taxonomy
// is intentionally small so the retry policy in `flush-projection-queue.ts`
// can decide locally whether to retry without re-parsing strings:
//
//   - `transient`        → network blips / 5xx-ish / Convex internal retry  → RETRY
//   - `validation`       → Zod or Convex arg-validator rejected the payload → NO RETRY
//   - `permission_denied`→ org-scope mismatch or auth gate                  → NO RETRY
//   - `not_found`        → mutation targeted a missing row                  → NO RETRY
//   - `internal`         → unexpected; treat as terminal for this item      → NO RETRY
//
// `toProjectionError` is the boundary normalizer: it accepts the unknown
// thrown / rejected value from Convex `runMutation` (Error, string,
// `ConvexError`-shaped object, etc.) and produces a typed `ProjectionError`.
// Convex errors are not statically importable from agent-core (the harness
// runs against a fake `runMutation` in tests), so we shape-check at runtime.

import { z } from "zod";

const TransientErrorSchema = z
  .object({
    kind: z.literal("transient"),
    message: z.string().max(1000),
    cause: z.string().max(1000).optional(),
  })
  .strict();

const ValidationErrorSchema = z
  .object({
    kind: z.literal("validation"),
    message: z.string().max(1000),
    field: z.string().max(256).optional(),
  })
  .strict();

const PermissionDeniedErrorSchema = z
  .object({
    kind: z.literal("permission_denied"),
    message: z.string().max(1000),
  })
  .strict();

const NotFoundErrorSchema = z
  .object({
    kind: z.literal("not_found"),
    message: z.string().max(1000),
  })
  .strict();

const InternalErrorSchema = z
  .object({
    kind: z.literal("internal"),
    message: z.string().max(1000),
    cause: z.string().max(1000).optional(),
  })
  .strict();

export const ProjectionErrorSchema = z.discriminatedUnion("kind", [
  TransientErrorSchema,
  ValidationErrorSchema,
  PermissionDeniedErrorSchema,
  NotFoundErrorSchema,
  InternalErrorSchema,
]);

export type ProjectionError = z.infer<typeof ProjectionErrorSchema>;

/** Only `transient` errors should trigger a retry in `flushProjectionQueue`. */
export function isTransient(err: ProjectionError): boolean {
  return err.kind === "transient";
}

const TRANSIENT_CODE_HINTS: ReadonlySet<string> = new Set([
  // Convex-level retry hints. The action runtime surfaces transient infra
  // problems with these strings in the `code` field of a thrown ConvexError.
  "TRANSIENT",
  "INTERNAL_RETRY",
  "DEADLINE_EXCEEDED",
  "UNAVAILABLE",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETDOWN",
  "ENETUNREACH",
  "FetchError",
]);

const PERMISSION_CODE_HINTS: ReadonlySet<string> = new Set([
  "UNAUTHORIZED",
  "FORBIDDEN",
  "PERMISSION_DENIED",
  "ORG_MISMATCH",
  "INVALID_PARENT",
]);

const NOT_FOUND_CODE_HINTS: ReadonlySet<string> = new Set([
  "NOT_FOUND",
  "CONVERSATION_NOT_FOUND",
  "TASK_NOT_FOUND",
]);

const VALIDATION_CODE_HINTS: ReadonlySet<string> = new Set([
  "INVALID_ARGUMENT",
  "INVALID_CONTENT",
  "INVALID_TITLE",
  "INVALID_INTENT",
  "INVALID_EMPLOYEE",
  "INVALID_HOOK_TOKEN",
  "INVALID_ATTACHMENT",
  "INVALID_RUN",
  "VALIDATION",
  "ArgumentValidationError",
]);

function truncate(value: string, max = 1000): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function extractCode(value: unknown): string | null {
  if (value && typeof value === "object") {
    const data = (value as Record<string, unknown>).data;
    if (data && typeof data === "object") {
      const code = (data as Record<string, unknown>).code;
      if (typeof code === "string") return code;
    }
    const code = (value as Record<string, unknown>).code;
    if (typeof code === "string") return code;
    const name = (value as Record<string, unknown>).name;
    if (typeof name === "string") return name;
  }
  return null;
}

function extractMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  if (value && typeof value === "object") {
    const message = (value as Record<string, unknown>).message;
    if (typeof message === "string") return message;
    const data = (value as Record<string, unknown>).data;
    if (data && typeof data === "object") {
      const innerMessage = (data as Record<string, unknown>).message;
      if (typeof innerMessage === "string") return innerMessage;
    }
  }
  return "unknown projection error";
}

function classifyByCode(code: string): ProjectionError["kind"] | null {
  if (TRANSIENT_CODE_HINTS.has(code)) return "transient";
  if (PERMISSION_CODE_HINTS.has(code)) return "permission_denied";
  if (NOT_FOUND_CODE_HINTS.has(code)) return "not_found";
  if (VALIDATION_CODE_HINTS.has(code)) return "validation";
  return null;
}

/**
 * Normalize anything `runMutation` (or our own code) might throw / reject into
 * a typed `ProjectionError`. Defaults to `internal` if no signal is recognized
 * — this is the safe default for retry purposes (no retry).
 */
export function toProjectionError(value: unknown): ProjectionError {
  if (value && typeof value === "object" && "kind" in value) {
    const parsed = ProjectionErrorSchema.safeParse(value);
    if (parsed.success) return parsed.data;
  }
  const message = truncate(extractMessage(value));
  const code = extractCode(value);
  if (code !== null) {
    const kind = classifyByCode(code);
    if (kind === "transient") {
      return { kind, message, cause: truncate(code) };
    }
    if (kind === "validation") {
      return { kind, message };
    }
    if (kind === "permission_denied" || kind === "not_found") {
      return { kind, message };
    }
  }
  return { kind: "internal", message };
}
