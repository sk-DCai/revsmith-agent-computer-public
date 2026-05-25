// Retention runner for the local-state SQLite DB. Phase 05 Chunk 7.
//
// Implements `docs/contracts/local-data-retention-policy.md`:
// - per-organization policy (the schema is plain Zod; callers compose it from
//   org/workspace overrides before passing in)
// - manual purge of local bodies and previews
// - preserves durable metadata while deleting local-only bodies
// - audit of purge actions via `audit_purge_log` (created in 0001_init.sql)
// - never deletes Workflow vendor durability (we don't own those tables)
// - never deletes Convex durable product rows (we never touch Convex at all)
//
// DP-05-e (LOCKED) defaults (overridable per-org via `RetentionPolicy`):
//   - stream_ledger: 30 days from `created_at`
//   - shell_logs:    14 days
//   - preview_cache: 7-day TTL OR 256 MiB LRU
//   - result_ref_bodies: indefinite until manual purge (explicit opt-in via
//     `purgeResultRefBodies: true`)
//   - replay_snapshots: last-N=10 per run (already enforced inline by
//     `sqlite-replay-snapshots.ts::save`; the retention runner is a backstop
//     that does nothing for snapshots unless `replaySnapshotsKeepPerRun` is
//     lower than the default)
//
// DP-05-l (LOCKED): no HarnessError schema delta. SQL failures route through
// `toStorageHarnessError`.
// R9 (LOCKED): the runner does not read row payloads back into the harness;
// it issues bulk DELETEs and reads only INTEGER counts (`changes`) and a
// random UUID for the audit row. No payload Zod re-parse is required here.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { toStorageHarnessError } from "./sqlite/errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite/sqlite-store.js";

// Re-export the same DP-05-e defaults that Chunks 5 already exposed so callers
// import them from one place when composing a policy.
export {
  PREVIEW_CACHE_DEFAULT_TTL_MS,
  PREVIEW_CACHE_MAX_BYTES,
} from "./sqlite/sqlite-preview-cache.js";
export { REPLAY_SNAPSHOTS_KEEP_PER_RUN } from "./sqlite/sqlite-replay-snapshots.js";

export const RetentionClassSchema = z.enum([
  "stream_ledger",
  "shell_logs",
  "result_ref_bodies",
  "preview_cache",
  "replay_snapshots",
]);
export type RetentionClass = z.infer<typeof RetentionClassSchema>;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const FOURTEEN_DAYS_MS = 14 * ONE_DAY_MS;
const THIRTY_DAYS_MS = 30 * ONE_DAY_MS;
const TWO_HUNDRED_FIFTY_SIX_MIB = 256 * 1024 * 1024;
const REPLAY_SNAPSHOTS_DEFAULT_KEEP = 10;

export const RetentionPolicySchema = z.object({
  streamLedgerDays: z.number().int().positive().default(30),
  shellLogsDays: z.number().int().positive().default(14),
  previewCacheTtlMs: z.number().int().positive().default(SEVEN_DAYS_MS),
  previewCacheMaxBytes: z
    .number()
    .int()
    .positive()
    .default(TWO_HUNDRED_FIFTY_SIX_MIB),
  replaySnapshotsKeepPerRun: z
    .number()
    .int()
    .positive()
    .default(REPLAY_SNAPSHOTS_DEFAULT_KEEP),
  // DP-05-e: result_ref_bodies are indefinite by default; explicit opt-in.
  purgeResultRefBodies: z.boolean().default(false),
});

export type RetentionPolicy = z.infer<typeof RetentionPolicySchema>;

export const DEFAULT_RETENTION_POLICY: RetentionPolicy =
  RetentionPolicySchema.parse({});

export const RetentionAuditEntrySchema = z.object({
  purgeId: z.string().min(1),
  className: RetentionClassSchema,
  rowsPurged: z.number().int().nonnegative(),
  purgedAt: z.string().datetime(),
  reason: z.string().optional(),
});
export type RetentionAuditEntry = z.infer<typeof RetentionAuditEntrySchema>;

export interface RetentionRunnerPort {
  run(args?: {
    readonly now?: Date;
  }): Promise<Result<RetentionAuditEntry[], HarnessError>>;
}

export interface CreateRetentionRunnerOptions {
  /**
   * Direct handle to the underlying SqliteStore. Bulk-purge SQL is unavoidable
   * (the five port interfaces deliberately do not expose `DELETE WHERE`); the
   * cleanest seam is to accept the store directly rather than reach through
   * `SqliteLocalState.__store`. The desktop wire-up already holds both
   * (`createSqliteLocalState({...}).__store`).
   */
  readonly store: SqliteStore;
  readonly policy?: RetentionPolicy;
  /** Test seam — defaults to `new Date()`. */
  readonly now?: () => Date;
}

interface ChangesRow {
  readonly changes: number;
}

interface SumRow {
  readonly total: number | null;
}

interface LruRow {
  readonly cache_key: string;
  readonly byte_size: number;
}

interface RunIdsRow {
  readonly agent_run_id: string;
}

const INSERT_AUDIT_SQL =
  "INSERT INTO audit_purge_log (purge_id, class_name, rows_purged, purged_at, reason) " +
  "VALUES (?, ?, ?, ?, ?)";

function changesFromTx(tx: SqliteTx): number {
  // SQLite `changes()` returns the row count of the *most recent* INSERT /
  // UPDATE / DELETE on this connection. Run inside the same transaction so the
  // value is the one we just produced.
  const stmt = tx.prepare<[], ChangesRow>("SELECT changes() AS changes");
  return stmt.get()?.changes ?? 0;
}

interface PurgeArgs {
  readonly store: SqliteStore;
  readonly cutoffIso: string;
}

function purgeStreamLedger({ store, cutoffIso }: PurgeArgs): number {
  return store.transaction((tx: SqliteTx): number => {
    const del = tx.prepare<[string], unknown>(
      "DELETE FROM agent_run_events WHERE created_at < ?",
    );
    del.run(cutoffIso);
    return changesFromTx(tx);
  });
}

function purgeShellLogs({ store, cutoffIso }: PurgeArgs): number {
  return store.transaction((tx: SqliteTx): number => {
    const del = tx.prepare<[string], unknown>(
      "DELETE FROM shell_logs WHERE created_at < ?",
    );
    del.run(cutoffIso);
    return changesFromTx(tx);
  });
}

function purgePreviewCacheExpired({
  store,
  cutoffIso,
}: PurgeArgs): number {
  // Sweep rows whose `expires_at` is set and already past. Rows with NULL
  // `expires_at` are never expired by TTL alone — only by the LRU sweep below.
  return store.transaction((tx: SqliteTx): number => {
    const del = tx.prepare<[string], unknown>(
      "DELETE FROM preview_cache WHERE expires_at IS NOT NULL AND expires_at < ?",
    );
    del.run(cutoffIso);
    return changesFromTx(tx);
  });
}

function purgePreviewCacheLru(
  store: SqliteStore,
  maxBytes: number,
): number {
  // Total bytes BEFORE LRU sweep. If under budget, do nothing.
  const sumStmt = store.prepare<[], SumRow>(
    "SELECT SUM(byte_size) AS total FROM preview_cache",
  );
  const totalRow = sumStmt.get();
  const total = totalRow?.total ?? 0;
  if (total <= maxBytes) return 0;

  // Walk LRU order (oldest accessed first), collect keys until projected
  // total is under budget, delete the collected keys in one transaction.
  const candidatesStmt = store.prepare<[], LruRow>(
    "SELECT cache_key, byte_size FROM preview_cache ORDER BY accessed_at ASC",
  );
  const candidates = candidatesStmt.all();
  const toDelete: string[] = [];
  let projected = total;
  for (const cand of candidates) {
    if (projected <= maxBytes) break;
    toDelete.push(cand.cache_key);
    projected -= cand.byte_size;
  }
  if (toDelete.length === 0) return 0;

  return store.transaction((tx: SqliteTx): number => {
    const del = tx.prepare<[string], unknown>(
      "DELETE FROM preview_cache WHERE cache_key = ?",
    );
    for (const k of toDelete) del.run(k);
    return toDelete.length;
  });
}

function purgeReplaySnapshots(
  store: SqliteStore,
  keepPerRun: number,
): number {
  // For each distinct agent_run_id, keep the top-N rows by `seq` and DELETE
  // the rest. The inner SELECT bounds the keep-set per run.
  const runsStmt = store.prepare<[], RunIdsRow>(
    "SELECT DISTINCT agent_run_id FROM replay_snapshots",
  );
  const runs = runsStmt.all();
  if (runs.length === 0) return 0;

  return store.transaction((tx: SqliteTx): number => {
    let totalDeleted = 0;
    const del = tx.prepare<[string, string, number], unknown>(
      "DELETE FROM replay_snapshots " +
        "WHERE agent_run_id = ? AND seq NOT IN (" +
        "  SELECT seq FROM replay_snapshots " +
        "  WHERE agent_run_id = ? ORDER BY seq DESC LIMIT ?" +
        ")",
    );
    for (const r of runs) {
      del.run(r.agent_run_id, r.agent_run_id, keepPerRun);
      totalDeleted += changesFromTx(tx);
    }
    return totalDeleted;
  });
}

function purgeResultRefBodies({
  store,
  cutoffIso,
}: PurgeArgs): number {
  // Conservative semantics (DP-05-e): only collects ALREADY-orphaned bodies
  // (`result_refs.local_body_deleted_at IS NOT NULL`) that are also older
  // than the cutoff. Bodies with no parent (orphans from a partial INSERT)
  // would also match here; that's intentional janitorial behavior.
  return store.transaction((tx: SqliteTx): number => {
    const del = tx.prepare<[string], unknown>(
      "DELETE FROM result_ref_bodies WHERE written_at < ? " +
        "AND ref_id IN (" +
        "  SELECT ref_id FROM result_refs WHERE local_body_deleted_at IS NOT NULL" +
        ")",
    );
    del.run(cutoffIso);
    return changesFromTx(tx);
  });
}

function writeAuditRow(
  store: SqliteStore,
  entry: RetentionAuditEntry,
): void {
  store.transaction((tx: SqliteTx) => {
    const insert = tx.prepare<
      [string, string, number, string, string | null],
      unknown
    >(INSERT_AUDIT_SQL);
    insert.run(
      entry.purgeId,
      entry.className,
      entry.rowsPurged,
      entry.purgedAt,
      entry.reason ?? null,
    );
  });
}

export interface ApplyRetentionArgs {
  readonly store: SqliteStore;
  readonly policy?: RetentionPolicy;
  readonly now?: Date;
}

/**
 * Pure runner: walks each retention class, applies the policy, writes one
 * `audit_purge_log` row per class with the rows-purged count, and returns
 * the audit entries. Never deletes durable metadata (`result_refs` itself,
 * Convex tables we don't own, Workflow vendor tables we don't own).
 */
export async function applyRetention(
  args: ApplyRetentionArgs,
): Promise<Result<RetentionAuditEntry[], HarnessError>> {
  const policy = args.policy ?? DEFAULT_RETENTION_POLICY;
  const nowDate = args.now ?? new Date();
  const purgedAtIso = nowDate.toISOString();
  const out: RetentionAuditEntry[] = [];

  const streamCutoff = new Date(
    nowDate.getTime() - policy.streamLedgerDays * ONE_DAY_MS,
  ).toISOString();
  const shellCutoff = new Date(
    nowDate.getTime() - policy.shellLogsDays * ONE_DAY_MS,
  ).toISOString();
  const previewCutoff = new Date(
    nowDate.getTime() - policy.previewCacheTtlMs,
  ).toISOString();
  // Bodies: anything older than the streamLedger cutoff that is already
  // marked deleted. Using the streamLedger window keeps the policy explicit
  // about the "indefinite" default — only an explicit opt-in (and a
  // policy with `streamLedgerDays`-sized horizon) triggers a body sweep.
  const bodyCutoff = streamCutoff;

  try {
    const streamDeleted = purgeStreamLedger({
      store: args.store,
      cutoffIso: streamCutoff,
    });
    const streamEntry: RetentionAuditEntry = {
      purgeId: crypto.randomUUID(),
      className: "stream_ledger",
      rowsPurged: streamDeleted,
      purgedAt: purgedAtIso,
    };
    writeAuditRow(args.store, streamEntry);
    out.push(streamEntry);

    const shellDeleted = purgeShellLogs({
      store: args.store,
      cutoffIso: shellCutoff,
    });
    const shellEntry: RetentionAuditEntry = {
      purgeId: crypto.randomUUID(),
      className: "shell_logs",
      rowsPurged: shellDeleted,
      purgedAt: purgedAtIso,
    };
    writeAuditRow(args.store, shellEntry);
    out.push(shellEntry);

    const previewExpired = purgePreviewCacheExpired({
      store: args.store,
      cutoffIso: previewCutoff,
    });
    const previewLru = purgePreviewCacheLru(
      args.store,
      policy.previewCacheMaxBytes,
    );
    const previewEntry: RetentionAuditEntry = {
      purgeId: crypto.randomUUID(),
      className: "preview_cache",
      rowsPurged: previewExpired + previewLru,
      purgedAt: purgedAtIso,
    };
    writeAuditRow(args.store, previewEntry);
    out.push(previewEntry);

    const replayDeleted = purgeReplaySnapshots(
      args.store,
      policy.replaySnapshotsKeepPerRun,
    );
    const replayEntry: RetentionAuditEntry = {
      purgeId: crypto.randomUUID(),
      className: "replay_snapshots",
      rowsPurged: replayDeleted,
      purgedAt: purgedAtIso,
    };
    writeAuditRow(args.store, replayEntry);
    out.push(replayEntry);

    if (policy.purgeResultRefBodies) {
      const bodiesDeleted = purgeResultRefBodies({
        store: args.store,
        cutoffIso: bodyCutoff,
      });
      const bodiesEntry: RetentionAuditEntry = {
        purgeId: crypto.randomUUID(),
        className: "result_ref_bodies",
        rowsPurged: bodiesDeleted,
        purgedAt: purgedAtIso,
        reason: "explicit purgeResultRefBodies opt-in",
      };
      writeAuditRow(args.store, bodiesEntry);
      out.push(bodiesEntry);
    }
  } catch (caught) {
    return err(toStorageHarnessError(caught, { op: "applyRetention" }));
  }

  return ok(out);
}

/**
 * Bound `applyRetention` to a store + policy and expose it through the
 * `RetentionRunnerPort` shape. Useful for the desktop wire-up that wants to
 * schedule periodic runs without re-passing the store each tick.
 */
export function createRetentionRunner(
  options: CreateRetentionRunnerOptions,
): RetentionRunnerPort {
  const policy = options.policy ?? DEFAULT_RETENTION_POLICY;
  const nowFn = options.now ?? ((): Date => new Date());
  return {
    async run(args): Promise<Result<RetentionAuditEntry[], HarnessError>> {
      return applyRetention({
        store: options.store,
        policy,
        now: args?.now ?? nowFn(),
      });
    },
  };
}
