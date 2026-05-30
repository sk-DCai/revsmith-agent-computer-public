// P5 — fuse LOCAL recall streams with the SAME P4 RRF fuser.
//
// Desktop recall reads the local SQLite mirror (FTS5 + sqlite-vec) instead of
// Convex, but the FUSION + weight + budget POLICY must be byte-for-byte the same
// as cloud recall (memory-and-tasks.md "Reuse the *same* fuser for local results
// — only the stream sources differ"). So this module reuses `fuse` (rrf.ts) and
// returns a `RecallResult` shaped exactly like the Convex recall action's output,
// which `runRecall` then weights + budgets. NOTHING about RRF/weights/budget is
// reimplemented here — only the stream wiring differs.
//
// The harness (`@revsmith/agent-harness` local-memory-recall) produces the
// ranked id streams + raw per-row signals; this is the agent-core seam that
// turns them into fused candidates. Defined structurally (not importing the
// harness types) so agent-core stays the policy owner and the harness stays the
// mechanics owner.

import { fuse, type RankedStream } from "./rrf.js";
import {
  type RecallResult,
  type RecalledCandidate,
  RecalledCandidateSchema,
} from "./recall-port.js";

/**
 * Raw per-row signals for one locally-recalled memory. Structural superset of
 * the harness `LocalRecallCandidate`; validated to `RecalledCandidate` so a
 * malformed row (e.g. an unexpected `type`) never reaches the weight table.
 */
export interface LocalCandidateSignals {
  readonly id: string;
  readonly content: string;
  readonly type: string;
  readonly pinnedByUser: boolean;
  readonly workspaceId?: string | null;
  readonly channel?: string | null;
  readonly sourceConversationId?: string | null;
  readonly supersededAt?: number | null;
  readonly lastConfirmedAt?: number | null;
}

export interface FuseLocalStreamsInput {
  /** Ranked id streams, best-first (lexical first, then vector — order is not
   * load-bearing: RRF is symmetric across streams). */
  readonly streams: readonly RankedStream[];
  /** Raw signals keyed by memory id, to re-attach after fusion. */
  readonly candidatesById: ReadonlyMap<string, LocalCandidateSignals>;
  /** Whether the vector stream folded into this turn (diagnostic passthrough). */
  readonly vectorIncluded: boolean;
}

/**
 * Fuse the local ranked streams via the shared RRF fuser and attach raw signals,
 * producing the same `RecallResult` shape the Convex recall action returns.
 * Cold-start safe: empty streams → `{ candidates: [] }` (the fuser returns [] and
 * there is nothing to attach). A signal row that fails `RecalledCandidateSchema`
 * is skipped (never crashes recall, never silently mis-weights).
 */
export function fuseLocalStreams(input: FuseLocalStreamsInput): RecallResult {
  const fused = fuse(input.streams);
  const candidates: RecalledCandidate[] = [];
  for (const { id, score } of fused) {
    const signals = input.candidatesById.get(id);
    if (signals === undefined) continue;
    const parsed = RecalledCandidateSchema.safeParse({
      id: signals.id,
      content: signals.content,
      type: signals.type,
      pinnedByUser: signals.pinnedByUser,
      rrfScore: score,
      workspaceId: signals.workspaceId ?? null,
      channel: signals.channel ?? null,
      sourceConversationId: signals.sourceConversationId ?? null,
      supersededAt: signals.supersededAt ?? null,
      lastConfirmedAt: signals.lastConfirmedAt ?? null,
    });
    if (!parsed.success) continue;
    candidates.push(parsed.data);
  }
  return { candidates, vectorIncluded: input.vectorIncluded };
}
