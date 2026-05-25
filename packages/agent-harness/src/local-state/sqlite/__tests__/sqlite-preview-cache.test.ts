// Vitest suite for the SQLite-backed `PreviewCachePort` (Phase 05 Chunk 5).
// Tests cover put/get round-trip, TTL expiry (default + explicit), LRU
// eviction by `accessed_at`, idempotent delete, and the encryption wire-through
// against a stub adapter (NOT a real cipher) — same pattern as the Chunk 4
// ref-store suite.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrations/index.js";
import {
  type BodyEncryptionAdapter,
  createSqlitePreviewCache,
} from "../sqlite-preview-cache.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-pcache-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(migrated.error)}`);
  }
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Returns a `now` source whose value is driven by the test. */
function makeMutableClock(startMs: number): {
  now: () => Date;
  advance: (deltaMs: number) => void;
  set: (ms: number) => void;
} {
  let current = startMs;
  return {
    now: (): Date => new Date(current),
    advance: (deltaMs: number): void => {
      current += deltaMs;
    },
    set: (ms: number): void => {
      current = ms;
    },
  };
}

/**
 * Byte-invert stub adapter — same shape as the Chunk 4 stub. NOT a real
 * cipher: `open(seal(x)) === x` and `seal(x) !== x` for non-zero plaintext.
 */
function createStubEncryption(): BodyEncryptionAdapter {
  function invert(bytes: Uint8Array): Uint8Array {
    const out = new Uint8Array(bytes.byteLength);
    for (let i = 0; i < bytes.byteLength; i += 1) {
      const b = bytes[i] ?? 0;
      out[i] = ~b & 0xff;
    }
    return out;
  }
  return {
    async seal(plaintext: Uint8Array) {
      return ok(invert(plaintext));
    },
    async open(ciphertext: Uint8Array) {
      return ok(invert(ciphertext));
    },
  };
}

describe("createSqlitePreviewCache - put/get round-trip", () => {
  it("put then get returns the same bytes and mediaType", async () => {
    const cache = createSqlitePreviewCache({ store });
    const bytes = new TextEncoder().encode("hello preview");
    const putR = await cache.put({
      key: "k1",
      bytes,
      mediaType: "text/plain",
    });
    expect(putR.isOk()).toBe(true);

    const getR = await cache.get("k1");
    expect(getR.isOk()).toBe(true);
    if (getR.isOk() && getR.value !== null) {
      expect(new TextDecoder().decode(getR.value.bytes)).toBe("hello preview");
      expect(getR.value.mediaType).toBe("text/plain");
    } else {
      throw new Error("expected non-null get");
    }
  });

  it("get on missing key returns ok(null)", async () => {
    const cache = createSqlitePreviewCache({ store });
    const r = await cache.get("does-not-exist");
    expect(r.isOk()).toBe(true);
    if (r.isOk()) expect(r.value).toBeNull();
  });
});

describe("createSqlitePreviewCache - TTL expiry", () => {
  it("explicit ttlMs expires and the row is removed on get", async () => {
    const clock = makeMutableClock(1_000_000);
    const cache = createSqlitePreviewCache({ store, now: clock.now });
    const putR = await cache.put({
      key: "k_exp",
      bytes: new Uint8Array([1, 2, 3]),
      ttlMs: 10,
    });
    expect(putR.isOk()).toBe(true);

    clock.advance(11);

    const getR = await cache.get("k_exp");
    expect(getR.isOk()).toBe(true);
    if (getR.isOk()) expect(getR.value).toBeNull();

    // Row should be gone from the table after the expired-on-get sweep.
    const row = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("k_exp");
    expect(row).toBeUndefined();
  });

  it("defaultTtlMs is applied when ttlMs is undefined", async () => {
    const clock = makeMutableClock(2_000_000);
    const cache = createSqlitePreviewCache({
      store,
      defaultTtlMs: 10,
      now: clock.now,
    });
    const putR = await cache.put({
      key: "k_default",
      bytes: new Uint8Array([9, 9]),
    });
    expect(putR.isOk()).toBe(true);

    clock.advance(11);
    const r = await cache.get("k_default");
    expect(r.isOk()).toBe(true);
    if (r.isOk()) expect(r.value).toBeNull();
  });
});

describe("createSqlitePreviewCache - upsert and delete", () => {
  it("put overwrites bytes when called twice with the same key", async () => {
    const cache = createSqlitePreviewCache({ store });
    await cache.put({ key: "u1", bytes: new TextEncoder().encode("first") });
    await cache.put({ key: "u1", bytes: new TextEncoder().encode("second") });
    const r = await cache.get("u1");
    expect(r.isOk()).toBe(true);
    if (r.isOk() && r.value !== null) {
      expect(new TextDecoder().decode(r.value.bytes)).toBe("second");
    } else {
      throw new Error("expected value after upsert");
    }
  });

  it("delete removes the key and is idempotent on missing keys", async () => {
    const cache = createSqlitePreviewCache({ store });
    await cache.put({ key: "d1", bytes: new Uint8Array([4]) });

    const del1 = await cache.delete("d1");
    expect(del1.isOk()).toBe(true);
    const gone = await cache.get("d1");
    expect(gone.isOk()).toBe(true);
    if (gone.isOk()) expect(gone.value).toBeNull();

    // Idempotent: deleting a never-existed key still returns ok(undefined).
    const del2 = await cache.delete("never-existed");
    expect(del2.isOk()).toBe(true);
  });
});

describe("createSqlitePreviewCache - LRU eviction", () => {
  it("evicts oldest accessed_at rows until the byte budget is restored", async () => {
    const clock = makeMutableClock(10_000_000);
    const cache = createSqlitePreviewCache({
      store,
      maxBytes: 1024,
      now: clock.now,
    });
    // Five 300-byte payloads = 1500 total > 1024 budget. After the fifth put,
    // eviction should drop the OLDEST until we're back under budget.
    for (let i = 0; i < 5; i += 1) {
      const payload = new Uint8Array(300).fill(i + 1);
      const putR = await cache.put({ key: `k${i}`, bytes: payload });
      expect(putR.isOk()).toBe(true);
      clock.advance(1); // each put gets a strictly newer accessed_at
    }

    const sumRow = store
      .prepare<[], { total: number | null }>(
        "SELECT SUM(byte_size) AS total FROM preview_cache",
      )
      .get();
    const total = sumRow?.total ?? 0;
    expect(total).toBeLessThanOrEqual(1024);

    // The oldest keys (`k0`, `k1`) must be gone; the newest must remain.
    const k0 = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("k0");
    expect(k0).toBeUndefined();
    const k4 = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("k4");
    expect(k4?.cache_key).toBe("k4");
  });

  it("get touches accessed_at so a freshly-read entry survives eviction", async () => {
    const clock = makeMutableClock(20_000_000);
    const cache = createSqlitePreviewCache({
      store,
      maxBytes: 600,
      now: clock.now,
    });
    // A (300B) at t=0
    await cache.put({ key: "A", bytes: new Uint8Array(300).fill(1) });
    clock.advance(1);
    // B (300B) at t=1 — both fit under the 600-byte budget so no eviction yet.
    await cache.put({ key: "B", bytes: new Uint8Array(300).fill(2) });
    clock.advance(1);
    // Touch A so its accessed_at becomes the freshest.
    const getA = await cache.get("A");
    expect(getA.isOk()).toBe(true);
    clock.advance(1);
    // Inserting C pushes us to 900 > 600 → eviction runs.
    await cache.put({ key: "C", bytes: new Uint8Array(300).fill(3) });

    // B was the oldest accessed_at (untouched since insert), so B should be
    // evicted, not A.
    const a = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("A");
    const b = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("B");
    const c = store
      .prepare<[string], { cache_key: string }>(
        "SELECT cache_key FROM preview_cache WHERE cache_key = ?",
      )
      .get("C");
    expect(a?.cache_key).toBe("A");
    expect(b).toBeUndefined();
    expect(c?.cache_key).toBe("C");
  });
});

describe("createSqlitePreviewCache - encryption wire-through", () => {
  it("round-trips bytes through a stub adapter; raw DB bytes != plaintext", async () => {
    const cache = createSqlitePreviewCache({
      store,
      encryption: createStubEncryption(),
    });
    const plaintext = new TextEncoder().encode("encrypt-me-preview");
    const putR = await cache.put({
      key: "enc1",
      bytes: plaintext,
      mediaType: "text/plain",
    });
    expect(putR.isOk()).toBe(true);

    // Raw DB bytes must NOT equal plaintext (the stub inverts each byte).
    const row = store
      .prepare<[string], { bytes: Buffer }>(
        "SELECT bytes FROM preview_cache WHERE cache_key = ?",
      )
      .get("enc1");
    const stored = row?.bytes;
    expect(stored).toBeDefined();
    if (!stored) return;
    const storedBytes = new Uint8Array(
      stored.buffer,
      stored.byteOffset,
      stored.byteLength,
    );
    expect(Array.from(storedBytes)).not.toEqual(Array.from(plaintext));

    // get returns plaintext.
    const getR = await cache.get("enc1");
    expect(getR.isOk()).toBe(true);
    if (getR.isOk() && getR.value !== null) {
      expect(new TextDecoder().decode(getR.value.bytes)).toBe(
        "encrypt-me-preview",
      );
    } else {
      throw new Error("expected non-null get");
    }
  });
});
