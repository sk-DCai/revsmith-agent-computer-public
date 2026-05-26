// Phase 09 — grant matcher.
//
// Thin orchestration over `GrantPort.findMatching`. Builds the request from
// the engine inputs (already classified by `risk-rules.ts` and
// `reuse-key.ts`) and returns the GrantMatch | null.
//
// This file is intentionally tiny — the heavy lifting (specificity
// ranking, expiry, reuse-key matching) lives on the Convex side in
// `_lib/permission.ts::pickBestGrant`. This is the agent-core seam so
// the engine never imports Convex internals.

import type { GrantMatch, GrantPort } from "./grant-port.js";
import type { ReuseKey } from "./reuse-key.js";

export interface MatchGrantInput {
  readonly orgId: string;
  readonly employeeId: string;
  readonly toolName: string;
  readonly actionType: string;
  readonly validatedArgs: unknown;
  readonly taskId?: string;
  readonly planId?: string;
  readonly reuseKey?: ReuseKey;
}

/**
 * Resolve the most-specific live grant for this tool call. Returns null
 * when no grant matches.
 *
 * The `scope` is derived from `actionType` (matching the Convex
 * `internalWriteGrantForApproval` 1:1 rule). When the caller has a
 * separate scope (e.g. composio toolkit-level), they should pass it as
 * `actionType`.
 */
export async function matchGrant(
  port: GrantPort,
  input: MatchGrantInput,
): Promise<GrantMatch | null> {
  return port.findMatching({
    orgId: input.orgId,
    employeeId: input.employeeId,
    scope: input.actionType,
    toolName: input.toolName,
    args: input.validatedArgs,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    ...(input.planId !== undefined ? { planId: input.planId } : {}),
    ...(input.reuseKey !== undefined ? { reuseKey: input.reuseKey } : {}),
  });
}
