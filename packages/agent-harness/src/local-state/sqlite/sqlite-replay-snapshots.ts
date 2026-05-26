// SQLite-backed `ReplaySnapshotPort`. Phase 05 Chunk 5.
//
// DP-05-c (LOCKED): replay snapshots stay PLAINTEXT. They are operational
// diagnostics; their payload is already a Zod-validated event-envelope-derived
// structure, and encrypting them would block post-crash inspection.
// DP-05-e (LOCKED): retention default is last-N=10 per run, exposed as a named
// constant so the retention runner in Chunk 7 can override per-org.
// DP-05-f (LOCKED): `SqliteStore` already applies WAL/NORMAL/FK ON/
// busy_timeout=5000.
// DP-05-l (LOCKED): no HarnessError schema delta. JSON-parse failure on the
// `snapshot_json` column maps to `programmer_error` (data on disk is corrupt
// or hand-edited — never the caller's fault). Storage failures route through
// `toStorageHarnessError`.
// R9 (LOCKED): the `snapshot` payload is typed `unknown` per the port — JSON
// validity is the only boundary check we can apply here; a stricter schema
// belongs at the caller that defines what `snapshot` actually is.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import type {
  ReplaySnapshotLoadArgs,
  ReplaySnapshotPort,
  ReplaySnapshotSaveArgs,
  ReplaySnapshotValue,
} from "../local-state-port.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite-store.js";

export const REPLAY_SNAPSHOTS_KEEP_PER_RUN = 10;

interface ReplaySnapshotRow {
  readonly seq: number;
  readonly snapshot_json: string;
}

// UPSERT so a re-save of the same `(agent_run_id, seq)` overwrites the prior
// payload — the PK alone wouldn't let us replace.
const UPSERT_SQL =
  "INSERT INTO replay_snapshots " +
  "(agent_run_id, seq, snapshot_json, created_at) " +
  "VALUES (?, ?, ?, ?) " +
  "ON CONFLICT(agent_run_id, seq) DO UPDATE SET " +
  "  snapshot_json = excluded.snapshot_json," +
  "  created_at = excluded.created_at";

// Prune older snapshots for this run, keeping the highest `keep` by `seq`.
// Two binds of the same `agent_run_id` — better-sqlite3 does not implicitly
// reuse positional placeholders.
const PRUNE_SQL =
  "DELETE FROM replay_snapshots " +
  "WHERE agent_run_id = ? AND seq NOT IN (" +
  "  SELECT seq FROM replay_snapshots " +
  "  WHERE agent_run_id = ? ORDER BY seq DESC LIMIT ?" +
  ")";

const LOAD_LATEST_SQL =
  "SELECT seq, snapshot_json FROM replay_snapshots " +
  "WHERE agent_run_id = ? ORDER BY seq DESC LIMIT 1";

const LOAD_AT_SQL =
  "SELECT seq, snapshot_json FROM replay_snapshots " +
  "WHERE agent_run_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 1";

export interface CreateSqliteReplaySnapshotsOptions {
  readonly store: SqliteStore;
  readonly keepPerRun?: number;
  readonly now?: () => Date;
}

export function createSqliteReplaySnapshots(
  options: CreateSqliteReplaySnapshotsOptions,
): ReplaySnapshotPort {
  const { store } = options;
  const keepPerRun = options.keepPerRun ?? REPLAY_SNAPSHOTS_KEEP_PER_RUN;
  const now = options.now ?? ((): Date => new Date());

  type UpsertBind = [string, number, string, string];
  type PruneBind = [string, string, number];

  const loadLatestStmt = store.prepare<[string], ReplaySnapshotRow>(
    LOAD_LATEST_SQL,
  );
  const loadAtStmt = store.prepare<[string, number], ReplaySnapshotRow>(
    LOAD_AT_SQL,
  );
  // DB review C1 (Phase 05 review): hoist write statements to factory time.
  const upsertStmt = store.prepare<UpsertBind, unknown>(UPSERT_SQL);
  const pruneStmt = store.prepare<PruneBind, unknown>(PRUNE_SQL);

  async function save(
    args: ReplaySnapshotSaveArgs,
  ): Promise<Result<void, HarnessError>> {
    let snapshotJson: string;
    try {
      snapshotJson = JSON.stringify(args.snapshot);
    } catch (caught) {
      // JSON.stringify throws on circular structures — that is a programmer
      // error at the call site, not a storage failure.
      return err({
        kind: "programmer_error",
        message: `snapshot not JSON-serializable: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
      });
    }
    const createdAt = now().toISOString();

    try {
      store.transaction((_tx: SqliteTx) => {
        upsertStmt.run(args.agentRunId, args.seq, snapshotJson, createdAt);
        pruneStmt.run(args.agentRunId, args.agentRunId, keepPerRun);
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "replay_snapshots.save" }),
      );
    }

    return ok(undefined);
  }

  async function load(
    args: ReplaySnapshotLoadArgs,
  ): Promise<Result<ReplaySnapshotValue | null, HarnessError>> {
    let row: ReplaySnapshotRow | undefined;
    try {
      row =
        args.atSeq === undefined
          ? loadLatestStmt.get(args.agentRunId)
          : loadAtStmt.get(args.agentRunId, args.atSeq);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "replay_snapshots.load" }),
      );
    }
    if (row === undefined) return ok(null);

    let snapshot: unknown;
    try {
      snapshot = JSON.parse(row.snapshot_json);
    } catch (caught) {
      // R9: the only schema we can enforce at this seam is "valid JSON". A
      // parse failure means the row was hand-edited or written by a buggy
      // future version — `programmer_error` is the right surface.
      return err({
        kind: "programmer_error",
        message: `corrupt snapshot: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
      });
    }

    return ok({ seq: row.seq, snapshot });
  }

  return { save, load };
}
