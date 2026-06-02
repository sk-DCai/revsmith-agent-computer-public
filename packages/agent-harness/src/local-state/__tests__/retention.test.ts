// Vitest suite for the retention runner (Phase 05 Chunk 7). Verifies:
// - stream_ledger rows older than the cutoff are purged; younger rows survive
// - shell_logs respect their own cutoff
// - preview_cache: expired rows are purged; LRU sweep fires when over budget
// - replay_snapshots: keep-top-N per run; the rest are purged
// - result_ref_bodies: gated behind explicit `purgeResultRefBodies: true`;
//   manual purge deletes old local bodies and stamps metadata
// - durable metadata in `result_refs` is NEVER deleted (preserved as a sanity
//   check after running with purgeResultRefBodies=true)
// - projection_queue_dead (P5): aged dead-letter rows are purged; the surviving
//   corrupt-row count is recorded in the audit `reason` (observability counter)
// - every class run writes an `audit_purge_log` row with the rows-purged count
// DP-05-e default policy mapping is exercised by the per-class control test.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../sqlite/migrations/index.js";
import {
  type SqliteStore,
  type SqliteTx,
  createSqliteStore,
} from "../sqlite/sqlite-store.js";
import {
  applyRetention,
  createRetentionRunner,
  DEFAULT_RETENTION_POLICY,
  type RetentionAuditEntry,
  RetentionPolicySchema,
} from "../retention.js";

let tmpDir: string;
let store: SqliteStore;

const NOW = new Date("2026-05-25T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function isoDaysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString();
}
function isoMsAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

function insertEvent(args: {
  agentRunId: string;
  seq: number;
  eventId: string;
  createdAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<
      [string, number, string, string, string, string, string],
      unknown
    >(
      "INSERT INTO agent_run_events " +
        "(agent_run_id, seq, event_id, type, source, created_at, payload_json) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    ins.run(
      args.agentRunId,
      args.seq,
      args.eventId,
      "message.created",
      "harness",
      args.createdAtIso,
      "{}",
    );
  });
}

function insertShellLog(args: {
  agentRunId: string;
  seq: number;
  createdAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<[string, string, number, string, string], unknown>(
      "INSERT INTO shell_logs (log_id, agent_run_id, seq, created_at, payload_json) " +
        "VALUES (?, ?, ?, ?, ?)",
    );
    ins.run(
      `log_${args.agentRunId}_${args.seq}`,
      args.agentRunId,
      args.seq,
      args.createdAtIso,
      "{}",
    );
  });
}

function insertPreviewCacheRow(args: {
  key: string;
  bytes: Uint8Array;
  expiresAtIso: string | null;
  accessedAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<
      [string, Uint8Array, string | null, string, number],
      unknown
    >(
      "INSERT INTO preview_cache " +
        "(cache_key, bytes, media_type, expires_at, accessed_at, byte_size) " +
        "VALUES (?, ?, NULL, ?, ?, ?)",
    );
    ins.run(
      args.key,
      args.bytes,
      args.expiresAtIso,
      args.accessedAtIso,
      args.bytes.byteLength,
    );
  });
}

function insertReplaySnapshot(args: {
  agentRunId: string;
  seq: number;
  createdAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<[string, number, string, string], unknown>(
      "INSERT INTO replay_snapshots (agent_run_id, seq, snapshot_json, created_at) " +
        "VALUES (?, ?, ?, ?)",
    );
    ins.run(args.agentRunId, args.seq, JSON.stringify({}), args.createdAtIso);
  });
}

function insertResultRef(args: {
  refId: string;
  agentRunId: string;
  localBodyDeletedAtIso: string | null;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<
      [string, string, string, string, string, string, string, string | null],
      unknown
    >(
      "INSERT INTO result_refs " +
        "(ref_id, agent_run_id, storage_kind, storage_json, " +
        " preview_kind, redaction_status, provenance_json, " +
        " promotion_state, created_at, local_body_deleted_at) " +
        "VALUES (?, ?, 'local_state', ?, ?, 'none', ?, ?, ?, ?)",
    );
    ins.run(
      args.refId,
      args.agentRunId,
      JSON.stringify({
        kind: "local_state",
        agentHostId: "test",
        localRefId: args.refId,
      }),
      "text",
      JSON.stringify({ createdAt: NOW.toISOString() }),
      "local_only",
      NOW.toISOString(),
      args.localBodyDeletedAtIso,
    );
  });
}

function insertResultRefBody(args: {
  refId: string;
  bytes: Uint8Array;
  writtenAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<[string, Uint8Array, string], unknown>(
      "INSERT INTO result_ref_bodies (ref_id, bytes, written_at) VALUES (?, ?, ?)",
    );
    ins.run(args.refId, args.bytes, args.writtenAtIso);
  });
}

function insertProjectionQueueItem(args: {
  itemId: string;
  agentRunId: string;
  seq: number;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<[string, string, number, string, string, string], unknown>(
      "INSERT INTO projection_queue " +
        "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at) " +
        "VALUES (?, 'message_timeline', ?, ?, ?, ?, ?)",
    );
    ins.run(
      args.itemId,
      args.agentRunId,
      args.seq,
      `${args.agentRunId}:${args.seq}:message_timeline`,
      "{}",
      NOW.toISOString(),
    );
  });
}

// P5: insert a quarantined (dead-lettered) projection row directly.
function insertDeadRow(args: {
  itemId: string;
  seq: number;
  deadAtIso: string;
}): void {
  store.transaction((tx: SqliteTx) => {
    const ins = tx.prepare<
      [string, number, string, string, string],
      unknown
    >(
      "INSERT INTO projection_queue_dead " +
        "(item_id, item_kind, agent_run_id, seq, idempotency_key, payload_json, enqueued_at, dead_reason, dead_at) " +
        "VALUES (?, 'message_timeline', 'run_dead', ?, ?, 'not-json', ?, 'corrupt projection_queue payload', ?)",
    );
    ins.run(
      args.itemId,
      args.seq,
      `run_dead:${args.seq}:message_timeline`,
      NOW.toISOString(),
      args.deadAtIso,
    );
  });
}

function countRows(table: string): number {
  const stmt = store.prepare<[], { c: number }>(
    `SELECT COUNT(*) AS c FROM ${table}`,
  );
  return stmt.get()?.c ?? 0;
}

function auditByClass(entries: RetentionAuditEntry[], className: string) {
  return entries.find((e) => e.className === className);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-retention-"));
  store = createSqliteStore({ dir: tmpDir });
  const m = runMigrations(store);
  if (m.isErr()) throw new Error(`migrate failed: ${JSON.stringify(m.error)}`);
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("applyRetention - DEFAULT_RETENTION_POLICY shape", () => {
  it("parses defaults equal to documented DP-05-e values", () => {
    expect(DEFAULT_RETENTION_POLICY.streamLedgerDays).toBe(30);
    expect(DEFAULT_RETENTION_POLICY.shellLogsDays).toBe(14);
    expect(DEFAULT_RETENTION_POLICY.previewCacheTtlMs).toBe(7 * DAY_MS);
    expect(DEFAULT_RETENTION_POLICY.previewCacheMaxBytes).toBe(
      256 * 1024 * 1024,
    );
    expect(DEFAULT_RETENTION_POLICY.replaySnapshotsKeepPerRun).toBe(10);
    expect(DEFAULT_RETENTION_POLICY.purgeResultRefBodies).toBe(false);
  });
});

describe("applyRetention - stream_ledger purge", () => {
  it("deletes rows older than streamLedgerDays; preserves newer rows", async () => {
    insertEvent({
      agentRunId: "run_old",
      seq: 1,
      eventId: "old_1",
      createdAtIso: isoDaysAgo(45),
    });
    insertEvent({
      agentRunId: "run_recent",
      seq: 1,
      eventId: "recent_1",
      createdAtIso: isoDaysAgo(5),
    });

    const r = await applyRetention({ store, now: NOW });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    const entry = auditByClass(r.value, "stream_ledger");
    expect(entry?.rowsPurged).toBe(1);
    expect(countRows("agent_run_events")).toBe(1);
  });

  it("honors a per-class override (streamLedgerDays=1 purges 2-day-old rows)", async () => {
    insertEvent({
      agentRunId: "run_one",
      seq: 1,
      eventId: "two_days",
      createdAtIso: isoDaysAgo(2),
    });
    insertEvent({
      agentRunId: "run_one",
      seq: 2,
      eventId: "today",
      createdAtIso: isoMsAgo(60 * 1000),
    });

    const policy = RetentionPolicySchema.parse({ streamLedgerDays: 1 });
    const r = await applyRetention({ store, policy, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const entry = auditByClass(r.value, "stream_ledger");
    expect(entry?.rowsPurged).toBe(1);
    expect(countRows("agent_run_events")).toBe(1);
  });

  it("does not delete event rows that still have pending projection queue items", async () => {
    insertEvent({
      agentRunId: "run_pending",
      seq: 1,
      eventId: "pending_1",
      createdAtIso: isoDaysAgo(45),
    });
    insertEvent({
      agentRunId: "run_done",
      seq: 1,
      eventId: "done_1",
      createdAtIso: isoDaysAgo(45),
    });
    insertProjectionQueueItem({
      itemId: "pending-projection",
      agentRunId: "run_pending",
      seq: 1,
    });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const survivors = store
      .prepare<[], { agent_run_id: string; seq: number }>(
        "SELECT agent_run_id, seq FROM agent_run_events ORDER BY agent_run_id",
      )
      .all();
    expect(survivors).toEqual([{ agent_run_id: "run_pending", seq: 1 }]);
    expect(auditByClass(r.value, "stream_ledger")?.rowsPurged).toBe(1);
  });
});

describe("applyRetention - audit_purge_log entries", () => {
  it("writes one audit row per class run with rows-purged count", async () => {
    insertEvent({
      agentRunId: "r",
      seq: 1,
      eventId: "e1",
      createdAtIso: isoDaysAgo(40),
    });
    insertShellLog({
      agentRunId: "r",
      seq: 1,
      createdAtIso: isoDaysAgo(20),
    });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const audit = store
      .prepare<[], { class_name: string; rows_purged: number }>(
        "SELECT class_name, rows_purged FROM audit_purge_log ORDER BY class_name",
      )
      .all();

    // Defaults: stream_ledger + shell_logs + preview_cache + replay_snapshots
    // + result_ref_bodies + projection_queue_dead (6 entries; result_ref_bodies
    // emits a "skipped" audit row when its opt-in gate is off, and
    // projection_queue_dead (P5) always emits its observability row, per the
    // Phase 05 review fix to keep the audit table the authoritative record of
    // every retention pass).
    expect(audit.length).toBe(6);
    const map = new Map(audit.map((a) => [a.class_name, a.rows_purged]));
    expect(map.get("stream_ledger")).toBe(1);
    expect(map.get("shell_logs")).toBe(1);
    // No preview cache or replay snapshots inserted -> 0.
    expect(map.get("preview_cache")).toBe(0);
    expect(map.get("replay_snapshots")).toBe(0);
    // Gated-off body purge still emits a 0-row audit entry.
    expect(map.get("result_ref_bodies")).toBe(0);
    // P5: no dead rows inserted -> 0 aged rows purged.
    expect(map.get("projection_queue_dead")).toBe(0);
  });
});

describe("applyRetention - result_ref_bodies opt-in gate (DP-05-e)", () => {
  it("default policy leaves bodies alone even when they look orphaned", async () => {
    insertResultRef({
      refId: "r1",
      agentRunId: "run_a",
      localBodyDeletedAtIso: isoDaysAgo(60),
    });
    insertResultRefBody({
      refId: "r1",
      bytes: new Uint8Array([1, 2, 3]),
      writtenAtIso: isoDaysAgo(60),
    });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    expect(countRows("result_ref_bodies")).toBe(1);
    // Gated off -> the audit entry exists but reports 0 rows purged with a
    // "skipped: ..." reason (Phase 05 review: audit completeness).
    const entry = auditByClass(r.value, "result_ref_bodies");
    expect(entry?.rowsPurged).toBe(0);
    expect(entry?.reason).toMatch(/^skipped:/);
  });

  it("with purgeResultRefBodies=true, deletes old bodies and stamps metadata", async () => {
    // Ref A: marked deleted, old body -> SHOULD be purged.
    insertResultRef({
      refId: "ref_a",
      agentRunId: "run_a",
      localBodyDeletedAtIso: isoDaysAgo(60),
    });
    insertResultRefBody({
      refId: "ref_a",
      bytes: new Uint8Array([0xa]),
      writtenAtIso: isoDaysAgo(60),
    });
    // Ref B: live (no local_body_deleted_at), old body -> SHOULD be purged
    // and stamped because this is an explicit manual local-body purge.
    insertResultRef({
      refId: "ref_b",
      agentRunId: "run_a",
      localBodyDeletedAtIso: null,
    });
    insertResultRefBody({
      refId: "ref_b",
      bytes: new Uint8Array([0xb]),
      writtenAtIso: isoDaysAgo(60),
    });
    // Ref C: marked deleted but body is recent -> MUST survive cutoff filter.
    insertResultRef({
      refId: "ref_c",
      agentRunId: "run_a",
      localBodyDeletedAtIso: isoDaysAgo(60),
    });
    insertResultRefBody({
      refId: "ref_c",
      bytes: new Uint8Array([0xc]),
      writtenAtIso: isoMsAgo(60 * 1000),
    });

    const policy = RetentionPolicySchema.parse({ purgeResultRefBodies: true });
    const r = await applyRetention({ store, policy, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const bodies = store
      .prepare<[], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies ORDER BY ref_id",
      )
      .all();
    expect(bodies.map((b) => b.ref_id)).toEqual(["ref_c"]);
    expect(auditByClass(r.value, "result_ref_bodies")?.rowsPurged).toBe(2);

    // Durable metadata: ALL three result_refs rows survive regardless.
    expect(countRows("result_refs")).toBe(3);
    const refs = store
      .prepare<[], { ref_id: string; local_body_deleted_at: string | null }>(
        "SELECT ref_id, local_body_deleted_at FROM result_refs ORDER BY ref_id",
      )
      .all();
    expect(refs).toEqual([
      { ref_id: "ref_a", local_body_deleted_at: isoDaysAgo(60) },
      { ref_id: "ref_b", local_body_deleted_at: NOW.toISOString() },
      { ref_id: "ref_c", local_body_deleted_at: isoDaysAgo(60) },
    ]);
  });
});

describe("applyRetention - replay_snapshots keep-top-N per run", () => {
  it("keepPerRun=2 leaves the 2 highest-seq rows per run", async () => {
    for (let i = 1; i <= 5; i += 1) {
      insertReplaySnapshot({
        agentRunId: "run_a",
        seq: i,
        createdAtIso: NOW.toISOString(),
      });
    }
    for (let i = 1; i <= 3; i += 1) {
      insertReplaySnapshot({
        agentRunId: "run_b",
        seq: i,
        createdAtIso: NOW.toISOString(),
      });
    }

    const policy = RetentionPolicySchema.parse({
      replaySnapshotsKeepPerRun: 2,
    });
    const r = await applyRetention({ store, policy, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    expect(countRows("replay_snapshots")).toBe(4); // 2 per run x 2 runs
    const surviving = store
      .prepare<[], { agent_run_id: string; seq: number }>(
        "SELECT agent_run_id, seq FROM replay_snapshots ORDER BY agent_run_id, seq",
      )
      .all();
    expect(surviving).toEqual([
      { agent_run_id: "run_a", seq: 4 },
      { agent_run_id: "run_a", seq: 5 },
      { agent_run_id: "run_b", seq: 2 },
      { agent_run_id: "run_b", seq: 3 },
    ]);

    const entry = auditByClass(r.value, "replay_snapshots");
    // Deleted: 3 (run_a: seq 1,2,3) + 1 (run_b: seq 1) = 4
    expect(entry?.rowsPurged).toBe(4);
  });
});

describe("applyRetention - preview_cache TTL + LRU", () => {
  it("expired rows are purged; non-expired survive", async () => {
    insertPreviewCacheRow({
      key: "expired",
      bytes: new Uint8Array(8),
      expiresAtIso: isoDaysAgo(8), // older than 7-day TTL
      accessedAtIso: isoDaysAgo(8),
    });
    insertPreviewCacheRow({
      key: "fresh",
      bytes: new Uint8Array(8),
      expiresAtIso: new Date(NOW.getTime() + 60_000).toISOString(),
      accessedAtIso: NOW.toISOString(),
    });
    insertPreviewCacheRow({
      key: "no_ttl",
      bytes: new Uint8Array(8),
      expiresAtIso: null,
      accessedAtIso: NOW.toISOString(),
    });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const survivors = store
      .prepare<[], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache ORDER BY cache_key",
      )
      .all();
    expect(survivors.map((s) => s.cache_key).sort()).toEqual([
      "fresh",
      "no_ttl",
    ]);
  });

  it("LRU sweep fires when total bytes exceed previewCacheMaxBytes", async () => {
    // 4 rows of 100 bytes each = 400 bytes total. Budget = 200.
    insertPreviewCacheRow({
      key: "oldest",
      bytes: new Uint8Array(100),
      expiresAtIso: null,
      accessedAtIso: isoDaysAgo(4),
    });
    insertPreviewCacheRow({
      key: "older",
      bytes: new Uint8Array(100),
      expiresAtIso: null,
      accessedAtIso: isoDaysAgo(3),
    });
    insertPreviewCacheRow({
      key: "newer",
      bytes: new Uint8Array(100),
      expiresAtIso: null,
      accessedAtIso: isoDaysAgo(2),
    });
    insertPreviewCacheRow({
      key: "newest",
      bytes: new Uint8Array(100),
      expiresAtIso: null,
      accessedAtIso: isoDaysAgo(1),
    });

    const policy = RetentionPolicySchema.parse({ previewCacheMaxBytes: 200 });
    const r = await applyRetention({ store, policy, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    // After LRU sweep we expect 2 survivors (the two newest).
    const survivors = store
      .prepare<[], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache ORDER BY cache_key",
      )
      .all();
    expect(survivors.map((s) => s.cache_key).sort()).toEqual([
      "newer",
      "newest",
    ]);
  });
});

describe("createRetentionRunner", () => {
  it("returns a RetentionRunnerPort that delegates to applyRetention", async () => {
    insertEvent({
      agentRunId: "r",
      seq: 1,
      eventId: "e1",
      createdAtIso: isoDaysAgo(40),
    });
    const runner = createRetentionRunner({ store, now: () => NOW });
    const r = await runner.run();
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    expect(auditByClass(r.value, "stream_ledger")?.rowsPurged).toBe(1);
  });

  it("`now` arg on the call overrides the runner's clock", async () => {
    insertEvent({
      agentRunId: "r",
      seq: 1,
      eventId: "e1",
      createdAtIso: NOW.toISOString(),
    });
    // Runner clock claims it is "today" -> 0 rows are 30 days old -> no purge.
    const runner = createRetentionRunner({ store, now: () => NOW });
    const r = await runner.run({
      now: new Date(NOW.getTime() + 60 * DAY_MS),
    });
    if (!r.isOk()) throw new Error("apply failed");
    expect(auditByClass(r.value, "stream_ledger")?.rowsPurged).toBe(1);
  });
});

describe("applyRetention - projection_queue_dead (P5)", () => {
  it("purges dead rows older than projectionDeadDays; keeps newer ones", async () => {
    insertDeadRow({ itemId: "old", seq: 1, deadAtIso: isoDaysAgo(45) });
    insertDeadRow({ itemId: "recent", seq: 2, deadAtIso: isoDaysAgo(5) });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const entry = auditByClass(r.value, "projection_queue_dead");
    // One aged row purged; one survives.
    expect(entry?.rowsPurged).toBe(1);
    expect(countRows("projection_queue_dead")).toBe(1);
    const survivor = store
      .prepare<[], { item_id: string }>(
        "SELECT item_id FROM projection_queue_dead",
      )
      .get();
    expect(survivor?.item_id).toBe("recent");
  });

  it("records the surviving dead-row count in the audit reason (observability)", async () => {
    insertDeadRow({ itemId: "d1", seq: 1, deadAtIso: isoDaysAgo(3) });
    insertDeadRow({ itemId: "d2", seq: 2, deadAtIso: isoDaysAgo(3) });

    const r = await applyRetention({ store, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const entry = auditByClass(r.value, "projection_queue_dead");
    expect(entry?.rowsPurged).toBe(0);
    expect(entry?.reason).toBe("surviving_dead_rows=2");

    // The same counter is persisted to the audit log row.
    const auditRow = store
      .prepare<[], { reason: string | null }>(
        "SELECT reason FROM audit_purge_log WHERE class_name = 'projection_queue_dead'",
      )
      .get();
    expect(auditRow?.reason).toBe("surviving_dead_rows=2");
  });

  it("honors a per-class override (projectionDeadDays=1 purges 2-day-old rows)", async () => {
    insertDeadRow({ itemId: "two-days", seq: 1, deadAtIso: isoDaysAgo(2) });
    insertDeadRow({ itemId: "fresh", seq: 2, deadAtIso: isoMsAgo(60 * 1000) });

    const policy = RetentionPolicySchema.parse({ projectionDeadDays: 1 });
    const r = await applyRetention({ store, policy, now: NOW });
    if (!r.isOk()) throw new Error("apply failed");

    const entry = auditByClass(r.value, "projection_queue_dead");
    expect(entry?.rowsPurged).toBe(1);
    expect(entry?.reason).toBe("surviving_dead_rows=1");
    expect(countRows("projection_queue_dead")).toBe(1);
  });
});

// Final sanity: a no-op retention pass (empty DB) writes 6 zero-count rows
// (one per class, including the gated-off result_ref_bodies skip-row and the
// P5 projection_queue_dead observability row) and returns ok. Guards against
// the runner accidentally throwing on an empty table.
describe("applyRetention - empty DB", () => {
  it("returns 6 zero-count audit entries on an empty DB", async () => {
    const r = await applyRetention({ store, now: NOW });
    expect(r.isOk()).toBe(true);
    if (!r.isOk()) return;
    expect(r.value.length).toBe(6);
    for (const e of r.value) expect(e.rowsPurged).toBe(0);
    // The audit log must have exactly the same entries; ok(...) value is the
    // truth source.
    expect(countRows("audit_purge_log")).toBe(6);
    // Sanity: `ok` import is used (silence noUnusedLocals).
    expect(typeof ok).toBe("function");
  });
});
