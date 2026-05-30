// LocalStatePort: aggregate boundary for desktop-hot local state.
//
// Per docs/contracts/local-state-contract.md, Phase 04 ships interfaces only.
// Phase 05 binds concrete `better-sqlite3` implementations behind this surface
// (stream ledger, result-body store, preview cache, replay snapshots,
// projection queue). The harness never sees SQLite directly.
//
// Phase 05 Chunk 6 append: `createSqliteLocalState` wires one `SqliteStore`
// through all five SQLite ports, satisfying R7 (single-writer invariant: one
// DB handle per agent-host process). The existing port interfaces stay
// byte-stable; the aggregator returns a `SqliteLocalState` superset that adds
// `close()` (the Phase 04 `LocalStatePort` deliberately does not own
// lifecycle, so we expose `close()` only on the aggregator return type).

import { type Result } from "neverthrow";
import { z } from "zod";
import type { LocalEventLedger } from "../events/local-event-ledger.js";
import type { ProjectionQueuePort } from "../projection/projection-queue.js";
import type { HarnessError } from "../runtime/errors.js";
import type { AgentRunId } from "../runtime/run-config.js";
import type { ResultRefStore } from "../vfs/result-ref-types.js";
import type { BodyEncryptionAdapter } from "./encryption.js";
import {
  createRetentionRunner,
  type RetentionPolicy,
  type RetentionRunnerPort,
} from "./retention.js";
import type { LocalMessageStore } from "./local-message-store.js";
import type { MessageCursorStore } from "./sync/message-cursor-store.js";
import {
  ensureMemoryVecTable,
  LOCAL_STATE_SCHEMA_VERSION,
  runMigrations,
} from "./sqlite/migrations/index.js";
import { createSqliteEventLedger } from "./sqlite/sqlite-event-ledger.js";
import { createSqliteMessageStore } from "./sqlite/sqlite-message-store.js";
import { createSqliteMessageCursorStore } from "./sync/sqlite/sqlite-message-cursor-store.js";
import { createSqlitePreviewCache } from "./sqlite/sqlite-preview-cache.js";
import { createSqliteProjectionQueue } from "./sqlite/sqlite-projection-queue.js";
import { createSqliteRefStore } from "./sqlite/sqlite-ref-store.js";
import { createSqliteReplaySnapshots } from "./sqlite/sqlite-replay-snapshots.js";
import {
  type SqliteStore,
  createSqliteStore,
} from "./sqlite/sqlite-store.js";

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
  /**
   * P1 (message-persistence rebuild): the local SQLite `messages` read model.
   * The desktop renders the transcript from here (contract §3); the desktop run
   * path writes finalized parts to it at part boundaries (§4).
   */
  readonly messageStore: LocalMessageStore;
  /**
   * Cutover C5: the per-conversation message-pull cursor. The desktop message
   * sync reads/advances `lastSeq` here so it only fetches inserts it does not
   * already have (the ONLY retained pull — §5). The mutable-entity sync this was
   * formerly part of is gone; tasks/approvals/schedules/memory/graph are read
   * live from Convex (C1) and written directly to Convex (C2/C3).
   */
  readonly messageCursorStore: MessageCursorStore;
}

// === Phase 05 Chunk 6: SQLite aggregator factory ===========================
//
// DP-05-g (LOCKED): `createSqliteLocalState` lives here, appended to the
// Phase 04 file, so the public surface in `src/index.ts` (closed in Chunk 7)
// gains exactly one factory + one schema + one type.
// R7 (single-writer invariant): the aggregator opens ONE `SqliteStore` and
// hands it to all five SQLite ports. `close()` calls `store.close()` exactly
// once - subsequent calls are idempotent because `createSqliteStore` flips an
// internal `closed` flag.
// DP-05-c (LOCKED): the optional `encryption` adapter wires through to
// `refStore` and `previewCache` only. `ledger`, `projectionQueue`, and
// `replaySnapshots` write plaintext (operational diagnostics matter; their
// payloads are already Zod-validated event envelopes).
// DP-05-l (LOCKED): no HarnessError schema delta. The factory throws if
// migrations fail (programmer/install-time error - the DB cannot be used
// without its schema) - this is acceptable because the factory runs at
// agent-host startup, before any user-facing surface is exposed. Callers
// catching this exception should fail-stop with an install error, not a
// runtime fallback.

// Phase 05 Chunk 7: the encryption adapter shape was previously declared
// locally in this file (and in `sqlite-ref-store.ts` / `sqlite-preview-cache.ts`).
// Chunk 7 consolidated all three into `local-state/encryption.ts`; this file
// re-exports the type so existing call sites compile unchanged. No behavior
// change beyond the import swap.
export type { BodyEncryptionAdapter };

// Re-export so consumers (Chunk 7 `src/index.ts`) can pull the constant from
// the aggregator module without reaching into `sqlite/migrations/index.ts`.
export { LOCAL_STATE_SCHEMA_VERSION };

// Zod-validated subset of the factory options. Function-shaped fields
// (`encryption`) cannot be schema-validated structurally, so they live on the
// TS type alongside the parsed scalar fields.
export const SqliteLocalStateOptionsSchema = z.object({
  dir: z.string().min(1),
  filename: z.string().min(1).optional(),
  readonly: z.boolean().optional(),
});

export type SqliteLocalStateOptions = z.infer<
  typeof SqliteLocalStateOptionsSchema
> & {
  readonly encryption?: BodyEncryptionAdapter;
};

/**
 * Aggregator superset of `LocalStatePort` that adds the DB lifecycle method.
 * The Phase 04 `LocalStatePort` interface stays byte-stable; callers that want
 * to own the close lifecycle should accept `SqliteLocalState` directly.
 *
 * The raw SqliteStore is kept in a module-local WeakMap so callers cannot
 * bypass port semantics through the package public API. Maintenance tasks use
 * narrow helpers such as `createRetentionRunnerForSqliteLocalState`.
 */
export interface SqliteLocalState extends LocalStatePort {
  /** Close the underlying SQLite store. Idempotent. */
  close(): void;
}

const sqliteStoresByPort = new WeakMap<SqliteLocalState, SqliteStore>();

/**
 * Build a `SqliteLocalState` wired against a single `SqliteStore`. Applies
 * pending migrations on open. Throws `HarnessError` if migrations fail (rare;
 * indicates a broken install). Encryption wires through to `refStore` and
 * `previewCache` only per DP-05-c.
 */
export function createSqliteLocalState(
  options: SqliteLocalStateOptions,
): SqliteLocalState {
  // Re-parse to fail fast on bad input. We pass scalar fields through the
  // Zod schema and forward `encryption` separately because it is a function
  // shape.
  const parsed = SqliteLocalStateOptionsSchema.parse({
    dir: options.dir,
    ...(options.filename === undefined ? {} : { filename: options.filename }),
    ...(options.readonly === undefined ? {} : { readonly: options.readonly }),
  });

  const store: SqliteStore = createSqliteStore(parsed);

  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    // Close the half-open DB to release the file handle before rethrowing.
    store.close();
    // The factory is a startup-time call; surfacing the typed HarnessError as
    // a thrown value is the right shape for install/programmer errors. The
    // `Result`-returning alternative would force every desktop launch site to
    // unwrap and either crash or fall back - there is no meaningful fallback.
    throw migrated.error;
  }

  // P5: complete the memory mirror trio by creating `memory_vec` when the
  // sqlite-vec extension loaded. Idempotent + best-effort — when the extension
  // is unavailable the table is skipped and recall degrades to the FTS5 lexical
  // floor (the base v4 tables `memory_items`/`memory_fts` are always present).
  ensureMemoryVecTable(store);

  const refStore = createSqliteRefStore({
    store,
    ...(options.encryption === undefined
      ? {}
      : { encryption: options.encryption }),
  });
  const previewCache = createSqlitePreviewCache({
    store,
    ...(options.encryption === undefined
      ? {}
      : { encryption: options.encryption }),
  });
  const ledger = createSqliteEventLedger({ store });
  const replaySnapshots = createSqliteReplaySnapshots({ store });
  const projectionQueue = createSqliteProjectionQueue({ store });
  // P1: the messages read model writes plaintext (sanitized uiParts, no raw
  // local-tool bytes — `@revsmith/shared` `sanitizeUiParts` redacts those at the
  // persist edge). It does NOT take the body-encryption adapter (which applies
  // to result-ref bodies + preview cache only, DP-05-c).
  const messageStore = createSqliteMessageStore({ store });
  // Cutover C5: the message-pull cursor (shared `sync_cursors` table). Like the
  // message store it writes plaintext and does NOT take the body-encryption
  // adapter (DP-05-c). The mutable-entity mirror it replaced is deleted.
  const messageCursorStore = createSqliteMessageCursorStore({ store });

  const port: SqliteLocalState = {
    ledger,
    refStore,
    previewCache,
    replaySnapshots,
    projectionQueue,
    messageStore,
    messageCursorStore,
    close(): void {
      // `createSqliteStore` keeps its own `closed` flag - double-close is a
      // no-op there - so we forward unconditionally.
      store.close();
    },
  };
  sqliteStoresByPort.set(port, store);
  return port;
}

/**
 * Convenience for callers that hold a `SqliteLocalState` reference and want
 * lifecycle to be expressed as a free function (matches Phase 02 child-process
 * shutdown patterns). Idempotent.
 */
export function closeSqliteLocalState(port: SqliteLocalState): void {
  port.close();
}

export interface CreateRetentionRunnerForSqliteLocalStateOptions {
  readonly policy?: RetentionPolicy;
  readonly now?: () => Date;
}

export function createRetentionRunnerForSqliteLocalState(
  port: SqliteLocalState,
  options: CreateRetentionRunnerForSqliteLocalStateOptions = {},
): RetentionRunnerPort {
  const store = sqliteStoresByPort.get(port);
  if (store === undefined) {
    throw new Error(
      "createRetentionRunnerForSqliteLocalState received an unknown SqliteLocalState",
    );
  }
  return createRetentionRunner({
    store,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}
