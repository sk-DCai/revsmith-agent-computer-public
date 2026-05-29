// Vitest suite for the SQLite-backed `ResultRefStore` (Phase 05 Chunk 4).
// Mirrors `vfs/vfs.test.ts::createInMemoryResultRefStore` against a real
// SQLite file under `os.tmpdir()` per DP-05-h, plus chunk-specific assertions:
// - delete-local-body preserves metadata
// - promote-to-cloud clears the body row and stamps local_body_deleted_at
// - encryption round-trip with a stub adapter (NOT a real cipher)
// - encryption.open failure propagates as the adapter's HarnessError

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Result, err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessError } from "../../../runtime/errors.js";
import { AgentRunIdSchema } from "../../../runtime/run-config.js";
import { runMigrations } from "../migrations/index.js";
import {
  type BodyEncryptionAdapter,
  createSqliteRefStore,
} from "../sqlite-ref-store.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

const RUN_ID = AgentRunIdSchema.parse("run_ref_a");

let tmpDir: string;
let store: SqliteStore;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-ref-"));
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

/**
 * Stub encryption adapter for tests. NOT a real cipher — it inverts each byte
 * (`x => ~x & 0xff`). Property used by the tests: ciphertext !== plaintext
 * for any non-zero plaintext, and `open(seal(x)) === x`.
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

/**
 * Stub encryption adapter whose `open` always fails. Used to assert that
 * `read()` propagates encryption failures verbatim.
 */
function createFailingOpenEncryption(): BodyEncryptionAdapter {
  return {
    async seal(plaintext: Uint8Array) {
      return ok(plaintext);
    },
    async open(_ciphertext: Uint8Array): Promise<Result<Uint8Array, HarnessError>> {
      return err({
        kind: "validation_error",
        path: ["ciphertext"],
        message: "tampered ciphertext",
      });
    },
  };
}

describe("createSqliteRefStore - create + read round-trip", () => {
  it("round-trips bytes and media type without encryption", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      contentType: "text/plain",
      bytes: "hello world",
      previewText: "hello world",
      previewKind: "text",
      agentRunId: RUN_ID,
    });
    expect(created.isOk()).toBe(true);
    if (!created.isOk()) return;
    const read = await refStore.read(created.value.refId);
    expect(read.isOk()).toBe(true);
    if (read.isOk()) {
      expect(new TextDecoder().decode(read.value.bytes)).toBe("hello world");
      expect(read.value.mediaType).toBe("text/plain");
    }
  });

  it("preview returns the supplied text + kind", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: new Uint8Array([1, 2, 3]),
      previewText: "<binary:3 bytes>",
      previewKind: "binary",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const preview = await refStore.preview(created.value.refId);
    expect(preview.isOk()).toBe(true);
    if (preview.isOk()) {
      expect(preview.value.previewKind).toBe("binary");
      expect(preview.value.previewText).toBe("<binary:3 bytes>");
    }
  });

  it("two refs created in the same run get distinct refIds", async () => {
    const refStore = createSqliteRefStore({ store });
    const a = await refStore.create({
      kind: "local_state",
      bytes: "a",
      agentRunId: RUN_ID,
    });
    const b = await refStore.create({
      kind: "local_state",
      bytes: "b",
      agentRunId: RUN_ID,
    });
    if (!a.isOk() || !b.isOk()) throw new Error("create failed");
    expect(a.value.refId).not.toBe(b.value.refId);
  });
});

describe("createSqliteRefStore - not_found", () => {
  it("read on missing refId returns tool_error not_found", async () => {
    const refStore = createSqliteRefStore({ store });
    const r = await refStore.read("does-not-exist");
    expect(r.isErr()).toBe(true);
    if (r.isErr()) {
      expect(r.error.kind).toBe("tool_error");
      if (r.error.kind === "tool_error") {
        expect(r.error.toolName).toBe("result_ref_store");
        expect(r.error.code).toBe("not_found");
      }
    }
  });

  it("preview on missing refId returns tool_error not_found", async () => {
    const refStore = createSqliteRefStore({ store });
    const p = await refStore.preview("does-not-exist");
    expect(p.isErr()).toBe(true);
    if (p.isErr() && p.error.kind === "tool_error") {
      expect(p.error.code).toBe("not_found");
    }
  });

  it("promote on missing refId returns tool_error not_found", async () => {
    const refStore = createSqliteRefStore({ store });
    const p = await refStore.promote("does-not-exist", {
      kind: "convex_storage",
      storageId: "stor_1",
    });
    expect(p.isErr()).toBe(true);
    if (p.isErr() && p.error.kind === "tool_error") {
      expect(p.error.code).toBe("not_found");
    }
  });

  it("getMetadata on missing refId returns tool_error not_found", async () => {
    const refStore = createSqliteRefStore({ store });
    const m = await refStore.getMetadata("does-not-exist");
    expect(m.isErr()).toBe(true);
    if (m.isErr() && m.error.kind === "tool_error") {
      expect(m.error.toolName).toBe("result_ref_store");
      expect(m.error.code).toBe("not_found");
    }
  });
});

describe("createSqliteRefStore - getMetadata (R-C5-1 per-run authz)", () => {
  it("returns the owning agentRunId and shape without touching the body", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      contentType: "application/json",
      bytes: '{"k":"v"}',
      previewText: '{"k":"v"}',
      previewKind: "struct",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const meta = await refStore.getMetadata(created.value.refId);
    expect(meta.isOk()).toBe(true);
    if (meta.isOk()) {
      expect(meta.value.agentRunId).toBe(RUN_ID);
      expect(meta.value.mediaType).toBe("application/json");
      expect(meta.value.byteSize).toBe(
        new TextEncoder().encode('{"k":"v"}').byteLength,
      );
      expect(meta.value.previewKind).toBe("struct");
      expect(meta.value.promotionState).toBe("local_only");
    }
  });

  it("distinguishes refs owned by different runs", async () => {
    const refStore = createSqliteRefStore({ store });
    const otherRunId = AgentRunIdSchema.parse("run_ref_b");
    const mine = await refStore.create({
      kind: "local_state",
      bytes: "mine",
      agentRunId: RUN_ID,
    });
    const theirs = await refStore.create({
      kind: "local_state",
      bytes: "theirs",
      agentRunId: otherRunId,
    });
    if (!mine.isOk() || !theirs.isOk()) throw new Error("create failed");
    const myMeta = await refStore.getMetadata(mine.value.refId);
    const theirMeta = await refStore.getMetadata(theirs.value.refId);
    expect(myMeta.isOk() && myMeta.value.agentRunId).toBe(RUN_ID);
    expect(theirMeta.isOk() && theirMeta.value.agentRunId).toBe(otherRunId);
  });

  it("still returns ownership metadata after the local body is deleted", async () => {
    // Ownership is a property of the ref, independent of whether the local
    // body still exists. A promoted/tombstoned ref must still resolve its
    // owning run so the authz check is decidable even when read() would 404.
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: "payload",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    const del = await refStore.deleteLocalBody(refId);
    expect(del.isOk()).toBe(true);

    // read() now 404s (body gone) but getMetadata() still resolves the owner.
    const read = await refStore.read(refId);
    expect(read.isErr()).toBe(true);
    const meta = await refStore.getMetadata(refId);
    expect(meta.isOk()).toBe(true);
    if (meta.isOk()) {
      expect(meta.value.agentRunId).toBe(RUN_ID);
    }
  });

  it("reflects promotion_state after promote()", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: "x",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    await refStore.promote(created.value.refId, {
      kind: "convex_storage",
      storageId: "s_new",
    });
    const meta = await refStore.getMetadata(created.value.refId);
    expect(meta.isOk()).toBe(true);
    if (meta.isOk()) {
      expect(meta.value.promotionState).toBe("promoted");
    }
  });
});

describe("createSqliteRefStore - deleteLocalBody", () => {
  it("removes the body but preserves metadata; subsequent read=not_found, preview still works", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      contentType: "text/plain",
      bytes: "payload",
      previewText: "payload",
      previewKind: "text",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    const del = await refStore.deleteLocalBody(refId);
    expect(del.isOk()).toBe(true);

    const read = await refStore.read(refId);
    expect(read.isErr()).toBe(true);
    if (read.isErr() && read.error.kind === "tool_error") {
      expect(read.error.code).toBe("not_found");
    }

    const preview = await refStore.preview(refId);
    expect(preview.isOk()).toBe(true);
    if (preview.isOk()) {
      expect(preview.value.previewText).toBe("payload");
    }

    // Direct DB inspection: metadata row exists, body row is gone, and
    // local_body_deleted_at is stamped.
    const meta = store
      .prepare<[string], { ref_id: string; local_body_deleted_at: string | null }>(
        "SELECT ref_id, local_body_deleted_at FROM result_refs WHERE ref_id = ?",
      )
      .get(refId);
    expect(meta?.ref_id).toBe(refId);
    expect(meta?.local_body_deleted_at).not.toBeNull();
    const body = store
      .prepare<[string], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(refId);
    expect(body).toBeUndefined();
  });

  it("is idempotent: deleting a non-existent ref returns ok(undefined)", async () => {
    const refStore = createSqliteRefStore({ store });
    const del = await refStore.deleteLocalBody("never-existed");
    expect(del.isOk()).toBe(true);
  });
});

describe("createSqliteRefStore - promote", () => {
  it("promote -> convex_storage updates discriminant AND deletes the local body AND stamps local_body_deleted_at", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: "to-be-promoted",
      previewText: "preview",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    const promoted = await refStore.promote(refId, {
      kind: "convex_storage",
      storageId: "stor_xyz",
    });
    expect(promoted.isOk()).toBe(true);
    if (promoted.isOk()) {
      expect(promoted.value.storage.kind).toBe("convex_storage");
    }

    // body gone, read=not_found
    const read = await refStore.read(refId);
    expect(read.isErr()).toBe(true);
    if (read.isErr() && read.error.kind === "tool_error") {
      expect(read.error.code).toBe("not_found");
    }

    // preview still works
    const preview = await refStore.preview(refId);
    expect(preview.isOk()).toBe(true);

    // DB-level: storage_kind updated, promotion_state='promoted',
    // local_body_deleted_at not null, body row deleted.
    const meta = store
      .prepare<
        [string],
        {
          storage_kind: string;
          promotion_state: string;
          local_body_deleted_at: string | null;
        }
      >(
        "SELECT storage_kind, promotion_state, local_body_deleted_at " +
          "FROM result_refs WHERE ref_id = ?",
      )
      .get(refId);
    expect(meta?.storage_kind).toBe("convex_storage");
    expect(meta?.promotion_state).toBe("promoted");
    expect(meta?.local_body_deleted_at).not.toBeNull();
    const body = store
      .prepare<[string], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(refId);
    expect(body).toBeUndefined();
  });

  it("promote -> desktop_file deletes the local body and updates discriminant", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: "df-body",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    const promoted = await refStore.promote(refId, {
      kind: "desktop_file",
      grantId: "grant_1",
      path: "/abs/path",
    });
    expect(promoted.isOk()).toBe(true);
    if (promoted.isOk()) {
      expect(promoted.value.storage).toEqual({
        kind: "desktop_file",
        grantId: "grant_1",
        path: "/abs/path",
      });
    }

    const body = store
      .prepare<[string], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(refId);
    expect(body).toBeUndefined();
  });

  it("promote -> local_state is a body no-op but updates promotion_state", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "local_state",
      bytes: "local-stays",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    const promoted = await refStore.promote(refId, {
      kind: "local_state",
      agentHostId: "sqlite",
      localRefId: refId,
    });
    expect(promoted.isOk()).toBe(true);

    // body row survives
    const body = store
      .prepare<[string], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(refId);
    expect(body?.ref_id).toBe(refId);

    // promotion_state flipped; local_body_deleted_at remains NULL.
    const meta = store
      .prepare<
        [string],
        { promotion_state: string; local_body_deleted_at: string | null }
      >(
        "SELECT promotion_state, local_body_deleted_at FROM result_refs " +
          "WHERE ref_id = ?",
      )
      .get(refId);
    expect(meta?.promotion_state).toBe("promoted");
    expect(meta?.local_body_deleted_at).toBeNull();

    // And the bytes are still readable (since the body row stayed).
    const read = await refStore.read(refId);
    expect(read.isOk()).toBe(true);
    if (read.isOk()) {
      expect(new TextDecoder().decode(read.value.bytes)).toBe("local-stays");
    }
  });
});

describe("createSqliteRefStore - non-local create writes metadata only", () => {
  it("create with kind=convex_storage writes only the metadata row, no result_ref_bodies row", async () => {
    const refStore = createSqliteRefStore({ store });
    const created = await refStore.create({
      kind: "convex_storage",
      bytes: "ignored-locally",
      agentRunId: RUN_ID,
    });
    expect(created.isOk()).toBe(true);
    if (!created.isOk()) return;

    const meta = store
      .prepare<[string], { ref_id: string; storage_kind: string }>(
        "SELECT ref_id, storage_kind FROM result_refs WHERE ref_id = ?",
      )
      .get(created.value.refId);
    expect(meta?.storage_kind).toBe("convex_storage");

    const body = store
      .prepare<[string], { ref_id: string }>(
        "SELECT ref_id FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(created.value.refId);
    expect(body).toBeUndefined();

    // read() must report not_found since there is no local body.
    const read = await refStore.read(created.value.refId);
    expect(read.isErr()).toBe(true);
    if (read.isErr() && read.error.kind === "tool_error") {
      expect(read.error.code).toBe("not_found");
    }
  });
});

describe("createSqliteRefStore - encryption wire-through", () => {
  it("round-trips through a stub adapter; raw DB bytes != plaintext", async () => {
    const refStore = createSqliteRefStore({
      store,
      encryption: createStubEncryption(),
    });
    const plaintext = "encrypt-me-please";
    const created = await refStore.create({
      kind: "local_state",
      contentType: "text/plain",
      bytes: plaintext,
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");
    const { refId } = created.value;

    // Raw DB inspection: stored bytes must NOT equal plaintext.
    const row = store
      .prepare<[string], { bytes: Buffer }>(
        "SELECT bytes FROM result_ref_bodies WHERE ref_id = ?",
      )
      .get(refId);
    const stored = row?.bytes;
    expect(stored).toBeDefined();
    if (!stored) return;
    const storedBytes = new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength);
    const plaintextBytes = new TextEncoder().encode(plaintext);
    expect(Array.from(storedBytes)).not.toEqual(Array.from(plaintextBytes));

    // read() returns plaintext.
    const read = await refStore.read(refId);
    expect(read.isOk()).toBe(true);
    if (read.isOk()) {
      expect(new TextDecoder().decode(read.value.bytes)).toBe(plaintext);
    }
  });

  it("read propagates encryption.open failure verbatim", async () => {
    // Create with a working adapter so the body is in the DB...
    const sealOk = createStubEncryption();
    const seedStore = createSqliteRefStore({ store, encryption: sealOk });
    const created = await seedStore.create({
      kind: "local_state",
      bytes: "anything",
      agentRunId: RUN_ID,
    });
    if (!created.isOk()) throw new Error("create failed");

    // ...then read through an adapter whose open() always errs.
    const failingStore = createSqliteRefStore({
      store,
      encryption: createFailingOpenEncryption(),
    });
    const read = await failingStore.read(created.value.refId);
    expect(read.isErr()).toBe(true);
    if (read.isErr()) {
      expect(read.error.kind).toBe("validation_error");
      if (read.error.kind === "validation_error") {
        expect(read.error.message).toBe("tampered ciphertext");
      }
    }
  });
});
