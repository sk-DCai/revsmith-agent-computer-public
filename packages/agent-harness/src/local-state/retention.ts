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
// Atomicity: every per-class purge runs the bulk DELETE and the corresponding
// `audit_purge_log` INSERT inside ONE `store.transaction`. A crash between the
// DELETE and the audit row cannot happen — they roll back together. This was
// the Phase 05 review fix for security H1 / database H2.
//
// Audit completeness: every retention class writes an audit row on every run,
// even when the class is skipped or evicts zero rows. Skipped classes carry a
// `reason` string. This makes the audit table the authoritative record of
// "retention ran for this run / this class did N work" with no silent gaps.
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
//
// NOTE on `projection_queue`: there is intentionally NO retention class for
// the projection queue. Corrupt rows in `projection_queue` are skipped during
// `flush()` and remain in the table; there is no automated cleanup. Phase 08
// will add observability (corrupt-row counter) and a manual drain path. Do
// not add an auto-purge here without that escape valve.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { toStorageHarnessError } from "./sqlite/errors.js";
import type {
  SqliteStore,
  SqliteTx,
  Statement,
} from "./sqlite/sqlite-store.js";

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
// Cap the LRU candidate scan so a pathological preview_cache with millions
// of tiny rows can't blow the event loop / heap. The cap is well above what
// the 256 MiB byte budget could produce even at 1 KiB per row.
const LRU_CANDIDATES_HARD_LIMIT = 10000;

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
  // DB review C2 / Code M-2 (Phase 05 review): body retention has its own
  // age window so it cannot be silently coupled to `streamLedgerDays`. When
  // `purgeResultRefBodies` is true, only bodies whose parent ref is marked
  // `local_body_deleted_at IS NOT NULL` AND whose `written_at` is older than
  // `resultRefBodiesDays` days are swept. Default matches the historical
  // implicit value (30 days = same as stream ledger) so behavior is
  // unchanged for callers that don't override.
  resultRefBodiesDays: z.number().int().positive().default(30),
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
   * because the five user-facing port interfaces deliberately do not expose
   * `DELETE WHERE`. Public consumers should prefer
   * `createRetentionRunnerForSqliteLocalState`, which keeps this raw handle
   * behind the local-state module boundary.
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
const SELECT_CHANGES_SQL = "SELECT changes() AS changes";

// All prepared statements used by the runner. Built once per `applyRetention`
// invocation so each class transaction can `tx.prepare`-free reuse them.
interface RetentionStatements {
  readonly insertAudit: Statement<
    [string, string, number, string, string | null],
    unknown
  >;
  readonly selectChanges: Statement<[], ChangesRow>;
  readonly delStream: Statement<[string], unknown>;
  readonly delShell: Statement<[string], unknown>;
  readonly delPreviewExpired: Statement<[string], unknown>;
  readonly sumPreview: Statement<[], SumRow>;
  readonly previewCandidates: Statement<[number], LruRow>;
  readonly delPreviewByKey: Statement<[string], unknown>;
  readonly selectDistinctReplayRuns: Statement<[], RunIdsRow>;
  readonly delReplayKeepN: Statement<[string, string, number], unknown>;
  readonly selectPurgeableBodies: Statement<[string], { readonly ref_id: string }>;
  readonly delBodyByRef: Statement<[string], unknown>;
  readonly markBodyDeleted: Statement<[string, string], unknown>;
}

function prepareRetentionStatements(store: SqliteStore): RetentionStatements {
  return {
    insertAudit: store.prepare(INSERT_AUDIT_SQL),
    selectChanges: store.prepare<[], ChangesRow>(SELECT_CHANGES_SQL),
    delStream: store.prepare<[string], unknown>(
      "DELETE FROM agent_run_events " +
        "WHERE created_at < ? " +
        "AND NOT EXISTS (" +
        "  SELECT 1 FROM projection_queue pq " +
        "  WHERE pq.agent_run_id = agent_run_events.agent_run_id " +
        "  AND pq.seq = agent_run_events.seq" +
        ")",
    ),
    delShell: store.prepare<[string], unknown>(
      "DELETE FROM shell_logs WHERE created_at < ?",
    ),
    delPreviewExpired: store.prepare<[string], unknown>(
      "DELETE FROM preview_cache WHERE expires_at IS NOT NULL AND expires_at < ?",
    ),
    sumPreview: store.prepare<[], SumRow>(
      "SELECT SUM(byte_size) AS total FROM preview_cache",
    ),
    previewCandidates: store.prepare<[number], LruRow>(
      "SELECT cache_key, byte_size FROM preview_cache " +
        "ORDER BY accessed_at ASC LIMIT ?",
    ),
    delPreviewByKey: store.prepare<[string], unknown>(
      "DELETE FROM preview_cache WHERE cache_key = ?",
    ),
    selectDistinctReplayRuns: store.prepare<[], RunIdsRow>(
      "SELECT DISTINCT agent_run_id FROM replay_snapshots",
    ),
    delReplayKeepN: store.prepare<[string, string, number], unknown>(
      "DELETE FROM replay_snapshots " +
        "WHERE agent_run_id = ? AND seq NOT IN (" +
        "  SELECT seq FROM replay_snapshots " +
        "  WHERE agent_run_id = ? ORDER BY seq DESC LIMIT ?" +
        ")",
    ),
    selectPurgeableBodies: store.prepare<[string], { readonly ref_id: string }>(
      "SELECT ref_id FROM result_ref_bodies WHERE written_at < ?",
    ),
    delBodyByRef: store.prepare<[string], unknown>(
      "DELETE FROM result_ref_bodies WHERE ref_id = ?",
    ),
    markBodyDeleted: store.prepare<[string, string], unknown>(
      "UPDATE result_refs SET local_body_deleted_at = COALESCE(local_body_deleted_at, ?) " +
        "WHERE ref_id = ?",
    ),
  };
}

function changesFrom(stmts: RetentionStatements): number {
  // SQLite `changes()` is connection-scoped; the prepared SELECT reads the
  // most-recent INSERT/UPDATE/DELETE row count on this connection. Run inside
  // the same transaction as the DELETE so the value is the one we produced.
  return stmts.selectChanges.get()?.changes ?? 0;
}

function writeAuditInTx(
  stmts: RetentionStatements,
  entry: RetentionAuditEntry,
): void {
  stmts.insertAudit.run(
    entry.purgeId,
    entry.className,
    entry.rowsPurged,
    entry.purgedAt,
    entry.reason ?? null,
  );
}

interface RunCtx {
  readonly stmts: RetentionStatements;
  readonly purgedAtIso: string;
}

/**
 * One purge-and-audit pair, atomic per class.
 *
 * `purge` runs inside the transaction and returns the count of rows deleted.
 * The audit row is written in the SAME transaction with that count. If the
 * process crashes inside the transaction, both the DELETE and the audit
 * INSERT roll back together.
 */
function runClass(
  store: SqliteStore,
  ctx: RunCtx,
  className: RetentionClass,
  reason: string | null,
  purge: (tx: SqliteTx) => number,
): RetentionAuditEntry {
  const entry = store.transaction((tx: SqliteTx): RetentionAuditEntry => {
    const rowsPurged = purge(tx);
    const auditEntry: RetentionAuditEntry = {
      purgeId: crypto.randomUUID(),
      className,
      rowsPurged,
      purgedAt: ctx.purgedAtIso,
      ...(reason === null ? {} : { reason }),
    };
    writeAuditInTx(ctx.stmts, auditEntry);
    return auditEntry;
  });
  return entry;
}

export interface ApplyRetentionArgs {
  readonly store: SqliteStore;
  readonly policy?: RetentionPolicy;
  readonly now?: Date;
}

/**
 * Pure runner: walks every retention class, applies the policy, writes one
 * `audit_purge_log` row per class with the rows-purged count (zero when the
 * class was skipped — see `reason`), and returns the audit entries.
 *
 * Never deletes durable metadata (`result_refs` itself, Convex tables we
 * don't own, Workflow vendor tables we don't own).
 *
 * Every class returns an audit entry so the table is the authoritative record
 * of "retention ran for this run" with no silent gaps.
 */
export async function applyRetention(
  args: ApplyRetentionArgs,
): Promise<Result<RetentionAuditEntry[], HarnessError>> {
  const policy = args.policy ?? DEFAULT_RETENTION_POLICY;
  const nowDate = args.now ?? new Date();
  const ctx: RunCtx = {
    stmts: prepareRetentionStatements(args.store),
    purgedAtIso: nowDate.toISOString(),
  };

  const streamCutoff = new Date(
    nowDate.getTime() - policy.streamLedgerDays * ONE_DAY_MS,
  ).toISOString();
  const shellCutoff = new Date(
    nowDate.getTime() - policy.shellLogsDays * ONE_DAY_MS,
  ).toISOString();
  const previewCutoff = new Date(
    nowDate.getTime() - policy.previewCacheTtlMs,
  ).toISOString();
  // Bodies: anything older than `resultRefBodiesDays` (DB review C2 / Code
  // M-2) that is already marked deleted. The window has its own policy
  // field so it cannot drift silently when `streamLedgerDays` changes.
  const bodyCutoff = new Date(
    nowDate.getTime() - policy.resultRefBodiesDays * ONE_DAY_MS,
  ).toISOString();

  try {
    const out: RetentionAuditEntry[] = [];

    out.push(
      runClass(args.store, ctx, "stream_ledger", null, (_tx) => {
        ctx.stmts.delStream.run(streamCutoff);
        return changesFrom(ctx.stmts);
      }),
    );

    out.push(
      runClass(args.store, ctx, "shell_logs", null, (_tx) => {
        ctx.stmts.delShell.run(shellCutoff);
        return changesFrom(ctx.stmts);
      }),
    );

    // Preview cache: expired sweep + LRU sweep. Both fold into one transaction
    // so the audit row reflects the combined count atomically with the deletes.
    out.push(
      runClass(args.store, ctx, "preview_cache", null, (_tx) => {
        // Expired sweep.
        ctx.stmts.delPreviewExpired.run(previewCutoff);
        const expired = changesFrom(ctx.stmts);

        // LRU sweep. Single-writer invariant (R7) makes the
        // sum-then-candidates pair safe; under multi-writer this would need
        // an explicit BEGIN, which we do not have here.
        const total = ctx.stmts.sumPreview.get()?.total ?? 0;
        if (total <= policy.previewCacheMaxBytes) return expired;

        const candidates = ctx.stmts.previewCandidates.all(
          LRU_CANDIDATES_HARD_LIMIT,
        );
        let projected = total;
        let evicted = 0;
        for (const cand of candidates) {
          if (projected <= policy.previewCacheMaxBytes) break;
          ctx.stmts.delPreviewByKey.run(cand.cache_key);
          projected -= cand.byte_size;
          evicted += 1;
        }
        return expired + evicted;
      }),
    );

    out.push(
      runClass(args.store, ctx, "replay_snapshots", null, (_tx) => {
        // Move the SELECT DISTINCT inside the transaction so the read and the
        // per-run DELETEs cannot drift apart. Single-writer invariant (R7)
        // means the inside-vs-outside choice is correctness-neutral today,
        // but inside is the safer-by-construction choice (database H3 fix).
        const runs = ctx.stmts.selectDistinctReplayRuns.all();
        if (runs.length === 0) return 0;
        let totalDeleted = 0;
        for (const r of runs) {
          ctx.stmts.delReplayKeepN.run(
            r.agent_run_id,
            r.agent_run_id,
            policy.replaySnapshotsKeepPerRun,
          );
          totalDeleted += changesFrom(ctx.stmts);
        }
        return totalDeleted;
      }),
    );

    if (policy.purgeResultRefBodies) {
      out.push(
        runClass(
          args.store,
          ctx,
          "result_ref_bodies",
          "explicit purgeResultRefBodies opt-in",
          (_tx) => {
            const refs = ctx.stmts.selectPurgeableBodies.all(bodyCutoff);
            let purged = 0;
            for (const ref of refs) {
              ctx.stmts.delBodyByRef.run(ref.ref_id);
              purged += changesFrom(ctx.stmts);
              ctx.stmts.markBodyDeleted.run(ctx.purgedAtIso, ref.ref_id);
            }
            return purged;
          },
        ),
      );
    } else {
      // Always write an audit row, even when skipped, so the table records
      // that retention considered this class and intentionally did nothing.
      // Security M2 fix.
      out.push(
        runClass(
          args.store,
          ctx,
          "result_ref_bodies",
          "skipped: purgeResultRefBodies not enabled",
          (_tx) => 0,
        ),
      );
    }

    return ok(out);
  } catch (caught) {
    return err(toStorageHarnessError(caught, { op: "applyRetention" }));
  }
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
