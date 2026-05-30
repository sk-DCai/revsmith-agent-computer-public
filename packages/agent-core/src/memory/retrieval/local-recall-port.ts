// P5 — desktop-local `RecallPort` adapter (local-first recall).
//
// Wraps the harness local recall mechanics (FTS5 + sqlite-vec over the SQLite
// memory mirror) behind the SAME `RecallPort` interface the Convex recall action
// implements, so the turn loop's `runRecall` is source-agnostic. On the desktop
// this is the DEFAULT recall path — it reads local SQLite first and NEVER blocks
// on Convex (contract §3; memory-and-tasks.md "Desktop recall reads local SQLite
// first"). Only the query embed may touch the network, and that happens inside
// the injected `runLocalStreams` callback (online → gateway; offline → no embed,
// FTS5-only — the LOCKED offline rule).
//
// The Convex `recall` action (P4) stays the CLOUD-worker path + the desktop
// fallback when the mirror is empty (pre-hydration) — wired by the host, not here.

import {
  fuseLocalStreams,
  type LocalCandidateSignals,
} from "./fuse-local-streams.js";
import type { RankedStream } from "./rrf.js";
import type { RecallPort, RecallRequest, RecallResult } from "./recall-port.js";

/** What the injected harness callback returns for one local recall. */
export interface LocalRecallStreams {
  readonly streams: readonly RankedStream[];
  readonly candidatesById: ReadonlyMap<string, LocalCandidateSignals>;
  readonly vectorIncluded: boolean;
}

/**
 * Run the local search streams for a request. The desktop host implements this
 * by calling the harness `createLocalMemoryRecall().recall(...)` — embedding the
 * query via the gateway first when online, or passing no embedding when offline
 * (FTS5-only). It MUST NOT touch Convex; this is the local-first guarantee.
 */
export type RunLocalStreams = (
  request: RecallRequest,
) => Promise<LocalRecallStreams> | LocalRecallStreams;

export interface CreateLocalRecallPortOptions {
  readonly runLocalStreams: RunLocalStreams;
}

/**
 * Build a `RecallPort` backed by the local SQLite mirror. Fuses the local
 * streams with the SAME P4 RRF fuser (via `fuseLocalStreams`) and returns the
 * RRF-fused candidates; `runRecall` applies the locked weight table + budget on
 * top, exactly as it does for cloud recall. Never throws for an empty mirror
 * (cold start / pre-hydration returns `{ candidates: [] }`).
 */
export function createLocalRecallPort(
  options: CreateLocalRecallPortOptions,
): RecallPort {
  return {
    async recall(request: RecallRequest): Promise<RecallResult> {
      const local = await options.runLocalStreams(request);
      return fuseLocalStreams({
        streams: local.streams,
        candidatesById: local.candidatesById,
        vectorIncluded: local.vectorIncluded,
      });
    },
  };
}
