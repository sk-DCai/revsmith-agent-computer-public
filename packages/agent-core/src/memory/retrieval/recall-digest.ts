// M2 — recall digest mapping (policy → prompt snippets).
//
// The two runtime recall adapters (desktop agent-host `start-run.ts` + the
// Convex cloud action `agentRunActions.ts`) used to take Convex's raw RRF-fused
// candidates and map each one straight to a `{ kind: "durable", text, score:
// rrfScore }` snippet in raw RRF order — the post-fusion weight table + budget
// (the product-policy half of recall) never ran.
//
// This module is the shared seam that closes that gap. It takes the policy
// output (`RunRecallResult` from `runRecall` → `selectWeightedCandidates`: the
// locked weight table + pin floor + diversify + char/item budget) plus the
// evidence stream and produces the runtime-neutral `MemoryRecallSnippet[]` the
// `MemoryReadPort.recallDigest` port returns. Both adapters call this, so the
// weighted/budgeted ordering and the durable→evidence mapping live in exactly
// one place (agent-core, runtime-neutral — no Convex import).
//
// It also surfaces the ids of the durable items that survived the budget so the
// M6 recall-touch write knows exactly which rows to bump `lastAccessedAt` /
// `accessCount` on (only items actually injected into the prompt are "accessed").

import type {
  DurableMemorySnippet,
  EvidenceMemorySnippet,
  MemoryRecallSnippet,
} from "../../turn-loop/types.js";
import type { RunRecallResult } from "./run-recall.js";

/** The recall-digest snippets plus the durable ids the budget kept (for M6). */
export interface RecallDigest {
  /** Durable + evidence snippets in policy order, ready for the prompt. */
  readonly snippets: readonly MemoryRecallSnippet[];
  /**
   * Ids of the durable memory items that survived the weight/budget pass and
   * were turned into prompt snippets. These are the rows the recall-touch write
   * (M6) bumps — only items the model actually sees count as "accessed".
   */
  readonly surfacedMemoryIds: readonly string[];
}

/**
 * Map a `runRecall` result (weighted + budgeted durable candidates) plus the
 * evidence stream into the runtime-neutral recall-digest snippets the
 * `recallDigest` port returns.
 *
 * Durable items keep their policy order (already sorted pin-first, then by
 * weighted score, diversified + budget-capped by `selectWeightedCandidates`).
 * The durable `score` carries the post-fusion `weightedScore` so any downstream
 * consumer that sorts by `score` keeps the policy ranking rather than the raw
 * RRF score.
 */
export function recallResultToDigest(result: RunRecallResult): RecallDigest {
  const durable: DurableMemorySnippet[] = result.items.map((candidate) => ({
    kind: "durable",
    text: candidate.content,
    score: candidate.weightedScore,
  }));

  const evidence: EvidenceMemorySnippet[] = result.evidence.map((ev) => ({
    kind: "evidence",
    text: ev.text,
    title: ev.title,
    score: ev.score,
    evidenceKind: ev.kind,
    entityMentions: ev.entityMentions,
    paths: ev.paths,
    apps: ev.apps,
    externalIds: ev.externalIds,
    sourceRefs: ev.sourceRefs,
    createdAt: ev.createdAt,
    conversationId: ev.conversationId,
    taskId: ev.taskId ?? null,
  }));

  return {
    snippets: [...durable, ...evidence],
    surfacedMemoryIds: result.items.map((candidate) => candidate.id),
  };
}
