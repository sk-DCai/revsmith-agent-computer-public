// SQLite-backed `MessageCursorStore` — the per-conversation message-pull cursor.
//
// Cutover C5 deleted the mutable-entity delta sync; what remains here is the
// cursor surface the insert-only message pull needs (the only retained pull —
// message-persistence-and-memory-changes.md §5). Reads/writes the shared
// `sync_cursors` table (retained until C6 drops tables).
//
// Mirrors the adapter pattern (sqlite-message-store.ts):
//   - async wrapper over synchronous better-sqlite3 (R2);
//   - Zod validation at the seam on every row read back (R9 —
//     `SyncCursorSchema.safeParse`, never `as SyncCursorRecord`);
//   - expected failures return `Result<T, HarnessError>` via
//     `toStorageHarnessError`.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../../../runtime/errors.js";
import { toStorageHarnessError } from "../../sqlite/errors.js";
import type { SqliteStore } from "../../sqlite/sqlite-store.js";
import {
  type MessageCursorStore,
  type SetCursorInput,
  type SyncCursorRecord,
  SyncCursorSchema,
} from "../message-cursor-store.js";

interface CursorDbRow {
  readonly scope_key: string;
  readonly last_rev: number | null;
  readonly last_seq: number | null;
  readonly updated_at: string;
}

export interface CreateSqliteMessageCursorStoreOptions {
  readonly store: SqliteStore;
  /** Override the wall clock (tests inject a deterministic ISO timestamp). */
  readonly now?: () => string;
}

export function createSqliteMessageCursorStore(
  options: CreateSqliteMessageCursorStoreOptions,
): MessageCursorStore {
  const { store } = options;
  const now = options.now ?? ((): string => new Date().toISOString());

  const selectCursorStmt = store.prepare<[string], CursorDbRow>(
    "SELECT scope_key, last_rev, last_seq, updated_at FROM sync_cursors WHERE scope_key = ?",
  );
  const upsertCursorStmt = store.prepare<
    [string, number | null, number | null, string],
    unknown
  >(
    "INSERT INTO sync_cursors (scope_key, last_rev, last_seq, updated_at) " +
      "VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(scope_key) DO UPDATE SET " +
      "  last_rev = excluded.last_rev, " +
      "  last_seq = excluded.last_seq, " +
      "  updated_at = excluded.updated_at",
  );

  async function getCursor(
    scopeKey: string,
  ): Promise<Result<SyncCursorRecord | null, HarnessError>> {
    let row: CursorDbRow | undefined;
    try {
      row = selectCursorStmt.get(scopeKey);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "message_cursor_store.getCursor" }),
      );
    }
    if (row === undefined) return ok(null);
    const parsed = SyncCursorSchema.safeParse({
      scopeKey: row.scope_key,
      lastRev: row.last_rev,
      lastSeq: row.last_seq,
      updatedAt: row.updated_at,
    });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return err({
        kind: "validation_error",
        path: first
          ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
          : [],
        message: `corrupt sync_cursors row at ${row.scope_key}: ${
          first ? first.message : "invalid row"
        }`,
      });
    }
    return ok(parsed.data);
  }

  async function setCursor(
    input: SetCursorInput,
  ): Promise<Result<void, HarnessError>> {
    const timestamp = now();
    try {
      upsertCursorStmt.run(
        input.scopeKey,
        input.lastRev ?? null,
        input.lastSeq ?? null,
        timestamp,
      );
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "message_cursor_store.setCursor" }),
      );
    }
    return ok(undefined);
  }

  return { getCursor, setCursor };
}
