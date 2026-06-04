// LocalMessageStore port (P1 — message-persistence rebuild).
//
// The desktop keeps a local SQLite `messages` read model for hot/replay/debug
// state while mounted chat renders finalized transcript rows from Convex. This
// port is the interface the runtime uses for local finalized-part snapshots,
// and the agent-host IPC can read those snapshots back when recovery plumbing
// needs them. The SQLite adapter lives in `./sqlite/sqlite-message-store.ts`;
// an in-memory impl backs unit tests of callers that don't want a real DB.
//
// Contract notes:
//   - Rows are a SUBSET of the Convex `messages` shape (contract §6); only the
//     `channel` field differs across origins.
//   - Messages are immutable → insert-only / UPSERT-by-id (contract §5). There
//     is no `rev`/tombstone here (mutable entities get those in P3).
//   - R9 (validation at the seam): every row read back across this port is
//     Zod-validated via `LocalMessageRowSchema` before crossing the boundary.
//   - Expected failures return `Result<T, HarnessError>`; we never throw for
//     storage/validation errors.

import type { Result } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";

/**
 * UIMessage role persisted on a row. Matches the AI SDK `UIMessage.role` union
 * the renderer consumes (`system` | `user` | `assistant`).
 */
export const LocalMessageRoleSchema = z.enum(["system", "user", "assistant"]);

export type LocalMessageRole = z.infer<typeof LocalMessageRoleSchema>;

/**
 * One row of the SQLite `messages` read model. Mirrors the table columns in
 * camelCase. `uiParts` is the sanitized `UIMessage.parts` array (validated as an
 * opaque array — the AI SDK part union is open/provider-extensible, so we do not
 * schema each part here; `@revsmith/shared` `sanitizeUiParts` produces it).
 */
export const LocalMessageRowSchema = z.object({
  messageId: z.string().min(1),
  conversationId: z.string().min(1),
  orgId: z.string().min(1),
  employeeId: z.string().nullable(),
  taskId: z.string().nullable(),
  agentRunId: z.string().nullable(),
  role: LocalMessageRoleSchema,
  kind: z.string().min(1),
  channel: z.string().min(1),
  content: z.string(),
  uiParts: z.array(z.unknown()).readonly(),
  requestId: z.string().nullable(),
  externalMessageId: z.string().nullable(),
  commitSeq: z.number().int().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type LocalMessageRow = z.infer<typeof LocalMessageRowSchema>;

/**
 * Input shape for `upsertFinalizedMessage`. Optional/nullable fields may be
 * omitted by callers; the adapter normalizes `undefined` → `null` at the
 * storage seam. `channel` defaults to `"dashboard"` (desktop origin).
 */
export interface UpsertFinalizedMessageInput {
  readonly messageId: string;
  readonly conversationId: string;
  readonly orgId: string;
  readonly employeeId?: string | null;
  readonly taskId?: string | null;
  readonly agentRunId?: string | null;
  readonly role: LocalMessageRole;
  readonly kind: string;
  readonly channel?: string;
  readonly content: string;
  readonly uiParts: readonly unknown[];
  readonly requestId?: string | null;
  readonly externalMessageId?: string | null;
  readonly commitSeq?: number | null;
  /** Wall-clock ISO timestamp; defaults to `new Date().toISOString()`. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface LocalMessageStore {
  /**
   * Insert or update a finalized message row, keyed by `messageId`. Idempotent:
   * re-upserting the same `messageId` overwrites content/parts (the live
   * projection flushes the same assistant message id repeatedly as parts
   * finalize). Also collapses on `(conversationId, requestId)` and
   * `(conversationId, externalMessageId)` so a row that echoes back through sync
   * lands exactly once — mirrors Convex `internalPersistFromUiMessages` dedupe.
   */
  upsertFinalizedMessage(
    input: UpsertFinalizedMessageInput,
  ): Promise<Result<void, HarnessError>>;
  /** Ordered (by `created_at`) transcript for a conversation. */
  listByConversation(
    conversationId: string,
  ): Promise<Result<readonly LocalMessageRow[], HarnessError>>;
  /** Single row by id, or `null` if absent. */
  getById(
    messageId: string,
  ): Promise<Result<LocalMessageRow | null, HarnessError>>;
}
