// SQLite-backed `PreviewCachePort`. Phase 05 Chunk 5.
//
// DP-05-c (LOCKED): preview cache `bytes` ARE encryption-eligible — when an
// adapter is supplied, the body is sealed before insert and opened on read.
// `byte_size` always reflects PLAINTEXT length so the LRU budget stays
// independent of cipher framing (consistent with Chunk 4 `result_refs`).
// DP-05-e (LOCKED): retention defaults are exposed as named constants so the
// retention runner in Chunk 7 can override them per-org without re-shaping the
// adapter API.
// DP-05-f (LOCKED): `SqliteStore` already applies WAL/NORMAL/FK ON/
// busy_timeout=5000; nothing to repeat here.
// DP-05-l (LOCKED): no HarnessError schema delta. Failures route through
// `toStorageHarnessError`; `encryption.open`/`encryption.seal` errors are
// already typed `HarnessError` per the adapter contract and propagate verbatim.
// R9 (LOCKED): the only cross-boundary values read are `bytes` (typed
// `Uint8Array`) and `media_type` (typed `string | null`); both are
// structurally trivial so no Zod re-parse is required at the seam. Cipher
// authenticity is enforced inside `encryption.open` (Phase 05 Chunk 7 wires the
// real AES-GCM adapter).
//
// Implementation notes:
// - LRU eviction runs in a follow-up transaction (not the same one as the
//   write) so a hot-path `put` stays cheap and idempotent. Eviction is a pure
//   `DELETE ... WHERE accessed_at IN (...)` and is safe to run concurrently;
//   the WAL writer-lock serializes anyway.
// - `seal` runs OUTSIDE any `store.transaction(...)` because better-sqlite3
//   transactions are synchronous and `seal` is async — same rule Chunk 4
//   documents.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import type { BodyEncryptionAdapter } from "../encryption.js";
import type {
  PreviewCachePort,
  PreviewCachePutArgs,
  PreviewCacheValue,
} from "../local-state-port.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite-store.js";

// Phase 05 Chunk 7: `BodyEncryptionAdapter` was previously declared locally
// here with a `TODO Chunk 7` marker; it now imports the canonical type from
// `../encryption.js`. No behavior change — the shape is identical.
export type { BodyEncryptionAdapter };

export const PREVIEW_CACHE_MAX_BYTES = 256 * 1024 * 1024; // 256 MiB
export const PREVIEW_CACHE_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d

// Code H-1 (Phase 05 review): cap LRU candidate scan so a pathological cache
// with millions of tiny entries cannot blow the heap / event loop. At the 256
// MiB byte budget and a 1 KiB minimum row, the cache cannot reach this many
// rows under normal use; the cap exists purely as a safety rail. Mirrors
// `LRU_CANDIDATES_HARD_LIMIT` in `retention.ts`.
const EVICTION_CANDIDATES_HARD_LIMIT = 10000;

interface PreviewCacheRow {
  readonly bytes: Buffer | Uint8Array;
  readonly media_type: string | null;
  readonly expires_at: string | null;
}

interface EvictionCandidateRow {
  readonly cache_key: string;
  readonly byte_size: number;
}

interface SumRow {
  readonly total: number | null;
}

// Order of columns matches the bind tuple below.
const UPSERT_SQL =
  "INSERT INTO preview_cache " +
  "(cache_key, bytes, media_type, expires_at, accessed_at, byte_size) " +
  "VALUES (?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(cache_key) DO UPDATE SET " +
  "  bytes = excluded.bytes," +
  "  media_type = excluded.media_type," +
  "  expires_at = excluded.expires_at," +
  "  accessed_at = excluded.accessed_at," +
  "  byte_size = excluded.byte_size";

const SELECT_SQL =
  "SELECT bytes, media_type, expires_at FROM preview_cache WHERE cache_key = ?";

const TOUCH_ACCESSED_SQL =
  "UPDATE preview_cache SET accessed_at = ? WHERE cache_key = ?";

const DELETE_SQL = "DELETE FROM preview_cache WHERE cache_key = ?";

const SUM_BYTES_SQL =
  "SELECT SUM(byte_size) AS total FROM preview_cache";

// Candidates ordered by LRU (oldest `accessed_at` first). Capped at
// EVICTION_CANDIDATES_HARD_LIMIT to bound peak heap on pathological tables;
// see Code H-1 review note.
const EVICTION_CANDIDATES_SQL =
  "SELECT cache_key, byte_size FROM preview_cache ORDER BY accessed_at ASC LIMIT ?";

export interface CreateSqlitePreviewCacheOptions {
  readonly store: SqliteStore;
  readonly encryption?: BodyEncryptionAdapter;
  readonly maxBytes?: number;
  readonly defaultTtlMs?: number;
  readonly now?: () => Date;
}

export function createSqlitePreviewCache(
  options: CreateSqlitePreviewCacheOptions,
): PreviewCachePort {
  const { store, encryption } = options;
  const maxBytes = options.maxBytes ?? PREVIEW_CACHE_MAX_BYTES;
  const defaultTtlMs = options.defaultTtlMs ?? PREVIEW_CACHE_DEFAULT_TTL_MS;
  const now = options.now ?? ((): Date => new Date());

  type UpsertBind = [
    string, // cache_key
    Uint8Array, // bytes
    string | null, // media_type
    string | null, // expires_at
    string, // accessed_at
    number, // byte_size
  ];

  const selectStmt = store.prepare<[string], PreviewCacheRow>(SELECT_SQL);
  const touchStmt = store.prepare<[string, string], unknown>(TOUCH_ACCESSED_SQL);
  const deleteStmt = store.prepare<[string], unknown>(DELETE_SQL);
  const sumBytesStmt = store.prepare<[], SumRow>(SUM_BYTES_SQL);
  const evictionCandidatesStmt = store.prepare<[number], EvictionCandidateRow>(
    EVICTION_CANDIDATES_SQL,
  );
  // Code L-2 / DB review (Phase 05 review): hoist `upsertStmt` to factory
  // time so `put()` is consistent with the rest of the file (selectStmt,
  // touchStmt, etc.) and avoids a prepared-statement lookup per write.
  const upsertStmt = store.prepare<UpsertBind, unknown>(UPSERT_SQL);

  async function sealIfNeeded(
    plaintext: Uint8Array,
  ): Promise<Result<Uint8Array, HarnessError>> {
    if (encryption === undefined) return ok(plaintext);
    return encryption.seal(plaintext);
  }

  async function openIfNeeded(
    ciphertext: Uint8Array,
  ): Promise<Result<Uint8Array, HarnessError>> {
    if (encryption === undefined) return ok(ciphertext);
    return encryption.open(ciphertext);
  }

  function evictIfOverBudget(): void {
    const totalRow = sumBytesStmt.get();
    const total = totalRow?.total ?? 0;
    if (total <= maxBytes) return;

    // Pull up to EVICTION_CANDIDATES_HARD_LIMIT rows in LRU order, walk
    // forward summing the *current* total downward as we mark candidates for
    // eviction, stop once we're under budget. Then delete the marked keys in
    // a single transaction so the budget restoration is atomic w.r.t.
    // concurrent reads.
    const candidates = evictionCandidatesStmt.all(
      EVICTION_CANDIDATES_HARD_LIMIT,
    );
    const toDelete: string[] = [];
    let projected = total;
    for (const cand of candidates) {
      if (projected <= maxBytes) break;
      toDelete.push(cand.cache_key);
      projected -= cand.byte_size;
    }
    if (toDelete.length === 0) return;

    // DB review C1 / Code H-2 (Phase 05 review): reuse the hoisted
    // `deleteStmt` rather than `tx.prepare(DELETE_SQL)` per call. better-
    // sqlite3 prepared statements are connection-scoped and safe to reuse
    // inside transactions.
    store.transaction((_tx: SqliteTx) => {
      for (const key of toDelete) {
        deleteStmt.run(key);
      }
    });
  }

  async function put(
    args: PreviewCachePutArgs,
  ): Promise<Result<void, HarnessError>> {
    const nowDate = now();
    const ttlMs = args.ttlMs ?? defaultTtlMs;
    const expiresAt =
      ttlMs === undefined
        ? null
        : new Date(nowDate.getTime() + ttlMs).toISOString();
    const accessedAt = nowDate.toISOString();

    // R9: bytes is already typed `Uint8Array` per the port; nothing to parse.
    const plaintext = args.bytes;
    const byteSize = plaintext.byteLength;

    // Seal BEFORE entering the transaction — see Chunk 4's note: better-sqlite3
    // transactions are synchronous and awaiting inside one breaks atomicity.
    const sealed = await sealIfNeeded(plaintext);
    if (sealed.isErr()) return err(sealed.error);
    const bodyBytes = sealed.value;

    try {
      const bind: UpsertBind = [
        args.key,
        bodyBytes,
        args.mediaType ?? null,
        expiresAt,
        accessedAt,
        byteSize,
      ];
      upsertStmt.run(...bind);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "preview_cache.put" }),
      );
    }

    // Opportunistic LRU eviction. Idempotent — a no-op when under budget.
    try {
      evictIfOverBudget();
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "preview_cache.put.evict" }),
      );
    }

    return ok(undefined);
  }

  async function get(
    key: string,
  ): Promise<Result<PreviewCacheValue | null, HarnessError>> {
    let row: PreviewCacheRow | undefined;
    try {
      row = selectStmt.get(key);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "preview_cache.get" }),
      );
    }
    if (row === undefined) return ok(null);

    const nowMs = now().getTime();
    if (row.expires_at !== null) {
      const expiresMs = Date.parse(row.expires_at);
      if (Number.isFinite(expiresMs) && expiresMs < nowMs) {
        // Expired — drop the row and report miss. LRU-on-get-of-expired is the
        // cheapest place to evict known-stale entries; the retention runner
        // (Chunk 7) is a backstop, not the only sweeper.
        try {
          deleteStmt.run(key);
        } catch (caught) {
          return err(
            toStorageHarnessError(caught, {
              op: "preview_cache.get.expireDelete",
            }),
          );
        }
        return ok(null);
      }
    }

    // LRU touch: bump accessed_at so this entry is freshest in the eviction
    // order. Even with concurrent writers, the WAL writer-lock serializes the
    // UPDATE; worst case it gets overwritten by another reader's touch — fine.
    try {
      touchStmt.run(new Date(nowMs).toISOString(), key);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "preview_cache.get.touch" }),
      );
    }

    // better-sqlite3 returns BLOB columns as Node `Buffer`. Buffer is a
    // Uint8Array subclass; normalize so callers never see a Node-specific
    // subtype on the public surface.
    const ciphertext =
      row.bytes instanceof Uint8Array
        ? new Uint8Array(
            row.bytes.buffer,
            row.bytes.byteOffset,
            row.bytes.byteLength,
          )
        : new Uint8Array(row.bytes);
    const opened = await openIfNeeded(ciphertext);
    if (opened.isErr()) return err(opened.error);

    return ok({
      bytes: opened.value,
      ...(row.media_type === null ? {} : { mediaType: row.media_type }),
    });
  }

  async function del(key: string): Promise<Result<void, HarnessError>> {
    // Idempotent: deleting a non-existent key is a no-op (matches the
    // in-memory `byKey.delete(key)` semantics that Phase 04 documents).
    try {
      deleteStmt.run(key);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "preview_cache.delete" }),
      );
    }
    return ok(undefined);
  }

  return { get, put, delete: del };
}
