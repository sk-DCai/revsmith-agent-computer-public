// MessageCursorStore port — the per-conversation message-pull high-water mark.
//
// Cutover C5 narrowed SQLite to the desktop's in-flight runtime + the message
// read model (message-persistence-and-memory-changes.md §1-2). The mutable-entity
// delta sync (tasks/approvals/schedules/memory/graph `rev`/tombstone/apply rule)
// is GONE — those entities are read live from Convex (C1) and written directly to
// Convex (C2/C3). What survives is the ONE retained pull: insert-only messages.
//
// That pull needs a durable cursor so it only fetches message inserts it does not
// already have. This store is that cursor — and ONLY that. It is the slimmed
// remnant of the former `LocalSyncStore`; the mutable apply surface
// (`applyDelta`/`upsertLocal`/`getRow`/`listByScope` + the `SyncFamily`/
// `LocalSyncRow` schemas) was deleted with the sync it served.
//
// The backing table (`sync_cursors`) is shared and retained (C6 owns table
// drops). The message family advances `lastSeq`; `lastRev` survives in the row
// shape because the table column survives until C6, but no writer sets it now.
//
// Contract notes:
//   - R9 (validation at the seam): every cursor read back is Zod-validated via
//     `SyncCursorSchema` before crossing the boundary.
//   - Expected failures return `Result<T, HarnessError>`; never throw for
//     storage/validation errors.

import type { Result } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../runtime/errors.js";

/**
 * Per-conversation message-pull cursor. The message family advances `lastSeq`;
 * `lastRev` is retained nullable for the shared `sync_cursors` row shape (the
 * column lives until C6 drops it) but is never set post-cutover.
 */
export const SyncCursorSchema = z.object({
  scopeKey: z.string().min(1),
  lastRev: z.number().int().nonnegative().nullable(),
  lastSeq: z.number().int().nonnegative().nullable(),
  updatedAt: z.string().min(1),
});

export type SyncCursorRecord = z.infer<typeof SyncCursorSchema>;

export interface SetCursorInput {
  readonly scopeKey: string;
  readonly lastRev?: number | null;
  readonly lastSeq?: number | null;
}

export interface MessageCursorStore {
  /** Read a cursor, or null if none has been set for `scopeKey`. */
  getCursor(
    scopeKey: string,
  ): Promise<Result<SyncCursorRecord | null, HarnessError>>;

  /** Upsert a cursor (high-water mark) for `scopeKey`. */
  setCursor(input: SetCursorInput): Promise<Result<void, HarnessError>>;
}

/**
 * Build the message pull-scope cursor key `msg:<conversationId>`. The desktop
 * sync driver and the cursor store agree on this format. (Pre-cutover this also
 * keyed tasks/approvals/schedules/memory/graph; those families are gone, so the
 * key has exactly one shape now.)
 */
export function syncCursorScopeKey(
  _family: "message",
  scopeId: string,
): string {
  // `_family` is retained (always `"message"`) so call sites read
  // self-documentingly at the seam; the key has exactly one prefix now.
  return `msg:${scopeId}`;
}
