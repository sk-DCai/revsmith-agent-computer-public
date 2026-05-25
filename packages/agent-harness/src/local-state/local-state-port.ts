// LocalStatePort: aggregate boundary for desktop-hot local state.
//
// Per docs/contracts/local-state-contract.md, Phase 04 ships interfaces only.
// Phase 05 binds concrete `better-sqlite3` implementations behind this surface
// (stream ledger, result-body store, preview cache, replay snapshots,
// projection queue). The harness never sees SQLite directly.

import { type Result } from "neverthrow";
import type { LocalEventLedger } from "../events/local-event-ledger.js";
import type { ProjectionQueuePort } from "../projection/projection-queue.js";
import type { HarnessError } from "../runtime/errors.js";
import type { AgentRunId } from "../runtime/run-config.js";
import type { ResultRefStore } from "../vfs/result-ref-types.js";

export interface PreviewCacheValue {
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
}

export interface PreviewCachePutArgs {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
  readonly ttlMs?: number;
}

export interface PreviewCachePort {
  get(key: string): Promise<Result<PreviewCacheValue | null, HarnessError>>;
  put(args: PreviewCachePutArgs): Promise<Result<void, HarnessError>>;
  delete(key: string): Promise<Result<void, HarnessError>>;
}

export interface ReplaySnapshotSaveArgs {
  readonly agentRunId: AgentRunId;
  readonly seq: number;
  readonly snapshot: unknown;
}

export interface ReplaySnapshotLoadArgs {
  readonly agentRunId: AgentRunId;
  readonly atSeq?: number;
}

export interface ReplaySnapshotValue {
  readonly seq: number;
  readonly snapshot: unknown;
}

export interface ReplaySnapshotPort {
  save(args: ReplaySnapshotSaveArgs): Promise<Result<void, HarnessError>>;
  load(
    args: ReplaySnapshotLoadArgs,
  ): Promise<Result<ReplaySnapshotValue | null, HarnessError>>;
}

export interface LocalStatePort {
  readonly ledger: LocalEventLedger;
  readonly refStore: ResultRefStore;
  readonly previewCache: PreviewCachePort;
  readonly replaySnapshots: ReplaySnapshotPort;
  readonly projectionQueue: ProjectionQueuePort;
}
