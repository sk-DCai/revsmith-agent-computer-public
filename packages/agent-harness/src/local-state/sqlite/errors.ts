// Boundary normalizer for SQLite failures.
//
// DP-05-l (LOCKED at architect pick): do NOT extend `HarnessErrorSchema`.
// Map SqliteError.code into existing variants:
//   SQLITE_CORRUPT                                    -> programmer_error
//   SQLITE_BUSY|SQLITE_FULL|SQLITE_IOERR|SQLITE_READONLY -> tool_error("sqlite")
//   SQLITE_CONSTRAINT                                  -> validation_error
//                                                        (path=["seq"] when the
//                                                        unique index on
//                                                        (agent_run_id, seq)
//                                                        fires) else tool_error
//                                                        with code "validation"
// Anything else falls through to `toHarnessError` so we never lose context.

import { type HarnessError, toHarnessError } from "../../runtime/errors.js";
import type { ToolErrorCode } from "../../tools/tool-call.js";

interface SqliteLikeError {
  readonly code: string;
  readonly message: string;
}

function hasSqliteCode(value: unknown): value is SqliteLikeError {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { code?: unknown; message?: unknown };
  return (
    typeof v.code === "string" &&
    v.code.startsWith("SQLITE_") &&
    typeof v.message === "string"
  );
}

function looksLikeAgentRunEventsSeqConstraint(message: string): boolean {
  // better-sqlite3 surfaces messages like:
  //   "UNIQUE constraint failed: agent_run_events.agent_run_id, agent_run_events.seq"
  return (
    message.includes("agent_run_events") &&
    message.includes("seq") &&
    message.toLowerCase().includes("unique")
  );
}

function toolError(
  code: ToolErrorCode,
  sqliteCode: string,
  message: string,
  op: string,
): HarnessError {
  return {
    kind: "tool_error",
    toolName: "sqlite",
    code,
    message: `${op}: ${sqliteCode}: ${message}`,
  };
}

export interface ToStorageHarnessErrorContext {
  readonly op: string;
}

/**
 * Convert an unknown thrown value from a `better-sqlite3` call into the closed
 * `HarnessError` union. Never widens the union; never leaks the absolute DB
 * path (the caller controls `op` and `message`).
 */
export function toStorageHarnessError(
  err: unknown,
  ctx: ToStorageHarnessErrorContext,
): HarnessError {
  if (!hasSqliteCode(err)) {
    return toHarnessError(err);
  }
  const { code, message } = err;
  switch (code) {
    case "SQLITE_CORRUPT":
      return {
        kind: "programmer_error",
        message: `${ctx.op}: SQLITE_CORRUPT: ${message}`,
      };
    case "SQLITE_BUSY":
      return toolError("timeout", code, message, ctx.op);
    case "SQLITE_FULL":
      return toolError("external", code, message, ctx.op);
    case "SQLITE_IOERR":
      return toolError("external", code, message, ctx.op);
    case "SQLITE_READONLY":
      return toolError("permission_denied", code, message, ctx.op);
    case "SQLITE_CONSTRAINT":
    case "SQLITE_CONSTRAINT_UNIQUE":
    case "SQLITE_CONSTRAINT_PRIMARYKEY":
      if (looksLikeAgentRunEventsSeqConstraint(message)) {
        return {
          kind: "validation_error",
          path: ["seq"],
          message: `${ctx.op}: ${code}: ${message}`,
        };
      }
      return toolError("validation", code, message, ctx.op);
    default:
      return toolError("internal", code, message, ctx.op);
  }
}
