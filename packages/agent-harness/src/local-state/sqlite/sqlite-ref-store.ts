// SQLite-backed `ResultRefStore`. Phase 05 Chunk 4.
//
// DP-05-c (LOCKED): encryption applies to body bytes only — i.e. the
// `result_ref_bodies.bytes` column. The `result_refs` metadata row
// (`preview_text`, `media_type`, `provenance_json`, etc.) stays plaintext so
// retention, promotion, and post-crash diagnostics keep working. Preview cache
// encryption is wired by Chunk 5 against the same adapter type.
// DP-05-f (LOCKED): WAL/NORMAL/FK ON/busy_timeout=5000 are applied by
// `createSqliteStore`. The FK on `result_ref_bodies.ref_id -> result_refs.ref_id
// ON DELETE CASCADE` therefore fires; we still issue explicit child deletes for
// clarity in `promote()` / `deleteLocalBody()` instead of relying on cascade.
// DP-05-l (LOCKED): no HarnessError schema delta. Missing rows return
// `tool_error{ toolName: "result_ref_store", code: "not_found", ... }` to match
// the in-memory reference impl byte-for-byte; storage failures route through
// `toStorageHarnessError` (sqlite codes -> tool_error("sqlite") /
// programmer_error). The (optional) `encryption.open` failure is already a
// HarnessError per the adapter contract; we propagate it unchanged.
// R9 (LOCKED): every row crossing back into the harness is Zod-validated where
// the value participates in the public contract. Today the only such row read
// is `preview_kind`, parsed via `ResultRefPreviewKindSchema.safeParse()` in
// `preview()`. Full `ResultRef` reconstruction (`ResultRefSchema.safeParse`) is
// deferred until a consumer needs it — `read()` returns only typed bytes and
// `mediaType`, neither of which round-trip the full schema.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../runtime/errors.js";
import {
  type ResultRefCreateArgs,
  type ResultRefMetadataOutput,
  type ResultRefPreviewKind,
  ResultRefPreviewKindSchema,
  type ResultRefPreviewOutput,
  ResultRefPromotionStateSchema,
  type ResultRefReadOutput,
  type ResultRefStorage,
  type ResultRefStore,
} from "../../vfs/result-ref-types.js";
import { AgentRunIdSchema } from "../../runtime/run-config.js";
import type { BodyEncryptionAdapter } from "../encryption.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite-store.js";

// Phase 05 Chunk 7: `BodyEncryptionAdapter` was previously declared locally
// here with a `TODO Chunk 7` marker; it now imports the canonical type from
// `../encryption.js`. No behavior change — the shape is identical.
export type { BodyEncryptionAdapter };

interface ResultRefBodyRow {
  readonly bytes: Buffer | Uint8Array;
  readonly media_type: string | null;
}

interface ResultRefPreviewRow {
  readonly preview_text: string | null;
  readonly preview_kind: string;
}

interface ResultRefMetadataRow {
  readonly agent_run_id: string;
  readonly media_type: string | null;
  readonly byte_size: number | null;
  readonly preview_kind: string;
  readonly promotion_state: string;
}

interface ResultRefExistsRow {
  readonly ref_id: string;
}

// Local sentinel for the `agentHostId` stamp on `local_state` storage. The
// in-memory impl uses `"in-memory"`; we use `"sqlite"` so the on-disk row makes
// its provenance obvious. The desktop wire-up in Chunk 7 may override this via
// a future option if needed; today there is exactly one writer per host.
const SQLITE_AGENT_HOST_ID = "sqlite";

function toBytes(value: string | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return new TextEncoder().encode(value);
}

function buildInitialStorage(
  kind: ResultRefStorage["kind"],
  refId: string,
): ResultRefStorage {
  switch (kind) {
    case "local_state":
      return {
        kind: "local_state",
        agentHostId: SQLITE_AGENT_HOST_ID,
        localRefId: refId,
      };
    case "convex_storage":
      return { kind: "convex_storage", storageId: refId };
    case "cloud_blob":
      return { kind: "cloud_blob", key: refId };
    case "desktop_file":
      return { kind: "desktop_file", grantId: refId, path: `/scratch/${refId}` };
  }
}

function notFound(refId: string): HarnessError {
  return {
    kind: "tool_error",
    toolName: "result_ref_store",
    code: "not_found",
    message: `result ref not found: ${refId}`,
  };
}

const INSERT_REF_SQL =
  "INSERT INTO result_refs " +
  "(ref_id, agent_run_id, storage_kind, storage_json, media_type, byte_size, " +
  " preview_text, preview_kind, redaction_status, provenance_json, " +
  " promotion_state, created_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

const INSERT_BODY_SQL =
  "INSERT INTO result_ref_bodies (ref_id, bytes, media_type, written_at) " +
  "VALUES (?, ?, ?, ?)";

// JOIN on the metadata row so a deleted local body (`local_body_deleted_at IS
// NOT NULL`) is treated as gone even if a stale body row somehow survives.
const SELECT_BODY_SQL =
  "SELECT b.bytes AS bytes, b.media_type AS media_type " +
  "FROM result_ref_bodies b " +
  "INNER JOIN result_refs r ON r.ref_id = b.ref_id " +
  "WHERE b.ref_id = ? AND r.local_body_deleted_at IS NULL";

const SELECT_PREVIEW_SQL =
  "SELECT preview_text, preview_kind FROM result_refs WHERE ref_id = ?";

// Metadata-only read for per-run authorization (R-C5-1). Selects from the
// `result_refs` metadata row ONLY — never touches `result_ref_bodies` — so the
// body bytes never leave disk when the caller is denied. A promoted ref whose
// local body has been deleted still has a metadata row, so this lookup
// deliberately does NOT filter on `local_body_deleted_at`: ownership is a
// property of the ref, independent of whether the local body still exists.
const SELECT_METADATA_SQL =
  "SELECT agent_run_id, media_type, byte_size, preview_kind, promotion_state " +
  "FROM result_refs WHERE ref_id = ?";

const SELECT_REF_EXISTS_SQL =
  "SELECT ref_id FROM result_refs WHERE ref_id = ?";

const UPDATE_PROMOTE_SQL =
  "UPDATE result_refs " +
  "SET storage_kind = ?, storage_json = ?, promotion_state = 'promoted' " +
  "WHERE ref_id = ?";

const UPDATE_LOCAL_BODY_DELETED_SQL =
  "UPDATE result_refs SET local_body_deleted_at = ? WHERE ref_id = ?";

const DELETE_BODY_SQL = "DELETE FROM result_ref_bodies WHERE ref_id = ?";

export interface CreateSqliteRefStoreOptions {
  readonly store: SqliteStore;
  readonly encryption?: BodyEncryptionAdapter;
}

export function createSqliteRefStore(
  options: CreateSqliteRefStoreOptions,
): ResultRefStore {
  const { store, encryption } = options;

  type InsertRefBind = [
    string, // ref_id
    string, // agent_run_id
    string, // storage_kind
    string, // storage_json
    string | null, // media_type
    number | null, // byte_size
    string | null, // preview_text
    string, // preview_kind
    string, // redaction_status
    string, // provenance_json
    string, // promotion_state
    string, // created_at
  ];
  type InsertBodyBind = [
    string, // ref_id
    Uint8Array, // bytes
    string | null, // media_type
    string, // written_at
  ];

  const selectBodyStmt = store.prepare<[string], ResultRefBodyRow>(
    SELECT_BODY_SQL,
  );
  const selectPreviewStmt = store.prepare<[string], ResultRefPreviewRow>(
    SELECT_PREVIEW_SQL,
  );
  const selectMetadataStmt = store.prepare<[string], ResultRefMetadataRow>(
    SELECT_METADATA_SQL,
  );
  const selectRefExistsStmt = store.prepare<[string], ResultRefExistsRow>(
    SELECT_REF_EXISTS_SQL,
  );
  // DB review C1 / Code H-2 (Phase 05 review): hoist write statements to
  // factory time so transaction bodies do not call `tx.prepare` per
  // invocation. better-sqlite3 prepared statements are connection-scoped and
  // safe to reuse inside `store.transaction(...)` callbacks.
  const insertRefStmt = store.prepare<InsertRefBind, unknown>(INSERT_REF_SQL);
  const insertBodyStmt = store.prepare<InsertBodyBind, unknown>(INSERT_BODY_SQL);
  const updatePromoteStmt = store.prepare<
    [string, string, string],
    unknown
  >(UPDATE_PROMOTE_SQL);
  const deleteBodyStmt = store.prepare<[string], unknown>(DELETE_BODY_SQL);
  const markLocalBodyDeletedStmt = store.prepare<[string, string], unknown>(
    UPDATE_LOCAL_BODY_DELETED_SQL,
  );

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

  async function create(
    args: ResultRefCreateArgs,
  ): Promise<Result<{ refId: string }, HarnessError>> {
    // R9: never trust caller-provided IDs; allocate locally.
    const refId = crypto.randomUUID();
    const now = new Date().toISOString();
    const previewKind: ResultRefPreviewKind = args.previewKind ?? "text";
    const plaintext = toBytes(args.bytes);

    // Seal OUTSIDE the transaction. `store.transaction()` runs synchronously
    // and `encryption.seal` is async; awaiting inside the tx would break
    // atomicity. better-sqlite3 transactions never permit async work.
    const sealedResult =
      args.kind === "local_state" ? await sealIfNeeded(plaintext) : ok(plaintext);
    if (sealedResult.isErr()) return err(sealedResult.error);
    const bodyBytes = sealedResult.value;

    const storage = buildInitialStorage(args.kind, refId);
    const provenanceJson = JSON.stringify({
      ...(args.toolName === undefined ? {} : { toolName: args.toolName }),
      createdAt: now,
    });
    const mediaType = args.contentType ?? null;
    const byteSize = plaintext.byteLength;
    const previewText = args.previewText ?? null;

    try {
      store.transaction((_tx: SqliteTx) => {
        insertRefStmt.run(
          refId,
          args.agentRunId,
          storage.kind,
          JSON.stringify(storage),
          mediaType,
          byteSize,
          previewText,
          previewKind,
          "none",
          provenanceJson,
          "local_only",
          now,
        );
        if (args.kind === "local_state") {
          insertBodyStmt.run(refId, bodyBytes, mediaType, now);
        }
      });
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "result_ref_store.create" }));
    }

    return ok({ refId });
  }

  async function getMetadata(
    refId: string,
  ): Promise<Result<ResultRefMetadataOutput, HarnessError>> {
    let row: ResultRefMetadataRow | undefined;
    try {
      row = selectMetadataStmt.get(refId);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "result_ref_store.getMetadata" }),
      );
    }
    if (row === undefined) return err(notFound(refId));

    // R9: validate the cross-boundary values. `agent_run_id` is the value the
    // per-run authorization check (R-C5-1) compares against, so a corrupt or
    // empty stored value must surface as a typed error rather than a string
    // that silently fails the `!==` comparison.
    const parsedRunId = AgentRunIdSchema.safeParse(row.agent_run_id);
    if (!parsedRunId.success) {
      const first = parsedRunId.error.issues[0];
      return err({
        kind: "validation_error",
        path: ["agentRunId"],
        message: first
          ? `invalid agent_run_id: ${first.message}`
          : "invalid agent_run_id",
      });
    }

    const parsedKind = ResultRefPreviewKindSchema.safeParse(row.preview_kind);
    if (!parsedKind.success) {
      const first = parsedKind.error.issues[0];
      return err({
        kind: "validation_error",
        path: ["previewKind"],
        message: first
          ? `invalid preview_kind: ${first.message}`
          : "invalid preview_kind",
      });
    }

    const parsedPromotion = ResultRefPromotionStateSchema.safeParse(
      row.promotion_state,
    );
    if (!parsedPromotion.success) {
      const first = parsedPromotion.error.issues[0];
      return err({
        kind: "validation_error",
        path: ["promotionState"],
        message: first
          ? `invalid promotion_state: ${first.message}`
          : "invalid promotion_state",
      });
    }

    return ok({
      agentRunId: parsedRunId.data,
      ...(row.media_type === null ? {} : { mediaType: row.media_type }),
      ...(row.byte_size === null ? {} : { byteSize: row.byte_size }),
      previewKind: parsedKind.data,
      promotionState: parsedPromotion.data,
    });
  }

  async function read(
    refId: string,
  ): Promise<Result<ResultRefReadOutput, HarnessError>> {
    let row: ResultRefBodyRow | undefined;
    try {
      row = selectBodyStmt.get(refId);
    } catch (caught) {
      return err(toStorageHarnessError(caught, { op: "result_ref_store.read" }));
    }
    if (row === undefined) return err(notFound(refId));

    // better-sqlite3 returns BLOB columns as Node `Buffer`. Buffer is a
    // Uint8Array subclass; normalize to Uint8Array so callers see the public
    // contract type, never a Node-specific subtype.
    const ciphertext =
      row.bytes instanceof Uint8Array
        ? new Uint8Array(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength)
        : new Uint8Array(row.bytes);

    const opened = await openIfNeeded(ciphertext);
    if (opened.isErr()) return err(opened.error);

    return ok({
      bytes: opened.value,
      ...(row.media_type === null ? {} : { mediaType: row.media_type }),
    });
  }

  async function promote(
    refId: string,
    target: ResultRefStorage,
  ): Promise<
    Result<{ refId: string; storage: ResultRefStorage }, HarnessError>
  > {
    let exists: ResultRefExistsRow | undefined;
    try {
      exists = selectRefExistsStmt.get(refId);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "result_ref_store.promote" }),
      );
    }
    if (exists === undefined) return err(notFound(refId));

    const storageJson = JSON.stringify(target);
    const now = new Date().toISOString();

    try {
      store.transaction((_tx: SqliteTx) => {
        updatePromoteStmt.run(target.kind, storageJson, refId);
        if (target.kind !== "local_state") {
          deleteBodyStmt.run(refId);
          markLocalBodyDeletedStmt.run(now, refId);
        }
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "result_ref_store.promote" }),
      );
    }

    return ok({ refId, storage: target });
  }

  async function deleteLocalBody(
    refId: string,
  ): Promise<Result<void, HarnessError>> {
    const now = new Date().toISOString();
    try {
      store.transaction((_tx: SqliteTx) => {
        // Idempotent: deleting a non-existent body / non-existent ref is a
        // no-op (matches the in-memory `byId.delete(refId)` semantics).
        deleteBodyStmt.run(refId);
        markLocalBodyDeletedStmt.run(now, refId);
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "result_ref_store.deleteLocalBody" }),
      );
    }
    return ok(undefined);
  }

  async function preview(
    refId: string,
  ): Promise<Result<ResultRefPreviewOutput, HarnessError>> {
    let row: ResultRefPreviewRow | undefined;
    try {
      row = selectPreviewStmt.get(refId);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "result_ref_store.preview" }),
      );
    }
    if (row === undefined) return err(notFound(refId));

    // R9: validate the one cross-boundary value this method returns. A
    // corrupt DB (someone hand-edited `preview_kind`) maps to a typed error
    // rather than a thrown ZodError.
    const parsedKind = ResultRefPreviewKindSchema.safeParse(row.preview_kind);
    if (!parsedKind.success) {
      const first = parsedKind.error.issues[0];
      const message = first
        ? `invalid preview_kind: ${first.message}`
        : "invalid preview_kind";
      return err({
        kind: "validation_error",
        path: ["previewKind"],
        message,
      });
    }

    return ok({
      ...(row.preview_text === null ? {} : { previewText: row.preview_text }),
      previewKind: parsedKind.data,
    });
  }

  return { create, getMetadata, read, promote, deleteLocalBody, preview };
}
