// P4 — recall caller (policy composition).
//
// The turn loop calls this BEFORE the agent sees the user message and injects
// the returned top-K into the system-prompt context section. It honors the
// recall deadline (~100–150ms): whatever the data plane returns by the deadline
// folds in; a late vector is cached for the next turn by the data plane (the
// recall action returns lexical-only when the embed misses the deadline).
//
// Flow:
//   1. call the recall data plane (RRF-fused candidates + raw signals),
//   2. apply the locked post-fusion weight table + budget + diversify + pin
//      floor (`selectWeightedCandidates`).
//
// 0 LLM calls. Pure policy beyond the injected port.

import type { RecallPort, RecallRequest, RecallResult } from "./recall-port.js";
import {
  selectWeightedCandidates,
  type FusedCandidate,
  type RecallContext,
  type SelectOptions,
  type WeightedCandidate,
} from "./weight-and-budget.js";

/** Default recall deadline — the floor (~30–50ms) usually returns well within
 * this; the ~900ms vector embed usually does not, and folds in next turn. */
export const DEFAULT_RECALL_DEADLINE_MS = 150;

export interface RunRecallInput {
  readonly port: RecallPort;
  readonly employeeId: string;
  readonly query: string;
  readonly workspaceId?: string;
  readonly channel?: string;
  /** Query-time app facets for the app-match boost (P7 fills more). */
  readonly apps?: readonly string[];
  readonly limit?: number;
  readonly deadlineMs?: number;
  /** Injected for testability; defaults to `Date.now()`. */
  readonly now?: number;
  readonly select?: SelectOptions;
}

export interface RunRecallResult {
  readonly items: readonly WeightedCandidate[];
  readonly evidence: RecallResult["evidence"];
  /** True when the vector stream folded into this turn (diagnostic). */
  readonly vectorIncluded: boolean;
}

/**
 * Run recall and return the budgeted, weighted, pin-floored context items.
 * Cold start (no memories) returns `{ items: [] }` — never throws, never NaN.
 */
export async function runRecall(
  input: RunRecallInput,
): Promise<RunRecallResult> {
  const request: RecallRequest = {
    employeeId: input.employeeId,
    query: input.query,
    workspaceId: input.workspaceId,
    channel: input.channel,
    limit: input.limit,
    deadlineMs: input.deadlineMs ?? DEFAULT_RECALL_DEADLINE_MS,
  };

  const result = await input.port.recall(request);

  const context: RecallContext = {
    workspaceId: input.workspaceId,
    channel: input.channel,
    apps: input.apps,
    now: input.now,
  };

  // The port's candidates already match `FusedCandidate` structurally.
  const candidates: readonly FusedCandidate[] = result.candidates;
  const items = selectWeightedCandidates(candidates, context, input.select);

  return {
    items,
    evidence: result.evidence,
    vectorIncluded: result.vectorIncluded,
  };
}
