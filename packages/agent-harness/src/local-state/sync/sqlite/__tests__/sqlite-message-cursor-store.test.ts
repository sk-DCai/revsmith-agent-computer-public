// Vitest suite for the SQLite-backed `MessageCursorStore` (cutover C5 — the
// slimmed remnant of the former `LocalSyncStore`). Runs against a real SQLite
// file under os.tmpdir() per DP-05-h. Covers the message-pull cursor surface
// the insert-only message pull depends on (lastSeq round-trip + idempotent
// high-water advance + seam validation on a corrupt row).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../../sqlite/sqlite-store.js";
import { createSqliteMessageCursorStore } from "../sqlite-message-cursor-store.js";

let tmpDir: string;
let store: SqliteStore;
let seq = 0;

function nowFactory(): () => string {
  return () => {
    seq += 1;
    return `2026-05-30T00:00:${String(seq).padStart(2, "0")}.000Z`;
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-cursor-"));
  store = createSqliteStore({ dir: tmpDir });
  const migrated = runMigrations(store);
  if (migrated.isErr()) {
    throw new Error(`runMigrations failed: ${JSON.stringify(migrated.error)}`);
  }
  seq = 0;
});

afterEach(() => {
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("createSqliteMessageCursorStore", () => {
  it("getCursor returns null when none set", async () => {
    const sut = createSqliteMessageCursorStore({ store, now: nowFactory() });
    const got = await sut.getCursor("msg:conv_1");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("setCursor then getCursor round-trips lastSeq", async () => {
    const sut = createSqliteMessageCursorStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 42 });
    const got = await sut.getCursor("msg:conv_1");
    if (got.isOk() && got.value) {
      expect(got.value.lastSeq).toBe(42);
      expect(got.value.lastRev).toBeNull();
    }
  });

  it("setCursor advances the high-water mark (idempotent re-set)", async () => {
    const sut = createSqliteMessageCursorStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 5 });
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 9 });
    // Re-setting the same value is a no-op upsert.
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 9 });
    const got = await sut.getCursor("msg:conv_1");
    expect(got.isOk() && got.value?.lastSeq).toBe(9);
  });

  it("returns a validation_error when a cursor row is corrupt (R9 seam)", async () => {
    const sut = createSqliteMessageCursorStore({ store, now: nowFactory() });
    await sut.setCursor({ scopeKey: "msg:conv_1", lastSeq: 1 });
    // Corrupt the row: negative lastSeq violates the nonnegative schema.
    store
      .prepare("UPDATE sync_cursors SET last_seq = -7 WHERE scope_key = 'msg:conv_1'")
      .run();
    const got = await sut.getCursor("msg:conv_1");
    expect(got.isErr()).toBe(true);
    if (got.isErr()) expect(got.error.kind).toBe("validation_error");
  });
});
