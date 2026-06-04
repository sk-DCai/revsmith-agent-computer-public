// SQLite-backed `LocalMessageStore` (P1 — message-persistence rebuild).
//
// Materializes finalized message rows (with sanitized `uiParts`) into the local
// SQLite `messages` read model for hot/replay/debug state. Mounted chat renders
// finalized transcript rows from Convex. Mirrors the existing adapter pattern
// (sqlite-event-ledger.ts / sqlite-ref-store.ts):
//   - async wrapper over synchronous better-sqlite3 (R2);
//   - Zod validation at the seam on every row read back (R9 —
//     `LocalMessageRowSchema.safeParse`, never `as LocalMessageRow`);
//   - expected failures return `Result<T, HarnessError>` (storage errors route
//     through `toStorageHarnessError`).
//
// Dedupe model (contract §5, mirrors Convex `internalPersistFromUiMessages`):
//   UPSERT is keyed by `message_id`. A row may also collide on the partial
//   unique indexes `(conversation_id, request_id)` /
//   `(conversation_id, external_message_id)`. To make re-projection of the same
//   logical message idempotent under a *different* `message_id` (e.g. a desktop
//   row that later echoes back through sync), the write runs inside a
//   transaction: it first resolves any existing row by request/external id and
//   UPDATEs that row in place; otherwise it UPSERTs by `message_id`. This keeps
//   the message insert-only at the logical level while tolerating id changes on
//   sync (P3 reconciles local uuid → Convex Id).

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../runtime/errors.js";
import {
  type LocalMessageRow,
  LocalMessageRowSchema,
  type LocalMessageStore,
  type UpsertFinalizedMessageInput,
} from "../local-message-store.js";
import { toStorageHarnessError } from "./errors.js";
import type { SqliteStore, SqliteTx } from "./sqlite-store.js";

const DEFAULT_CHANNEL = "dashboard";

interface MessageDbRow {
  readonly message_id: string;
  readonly conversation_id: string;
  readonly org_id: string;
  readonly employee_id: string | null;
  readonly task_id: string | null;
  readonly agent_run_id: string | null;
  readonly role: string;
  readonly kind: string;
  readonly channel: string;
  readonly content: string;
  readonly ui_parts_json: string;
  readonly request_id: string | null;
  readonly external_message_id: string | null;
  readonly commit_seq: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ExistingIdRow {
  readonly message_id: string;
  readonly created_at: string;
}

const SELECT_BY_ID_SQL =
  "SELECT message_id, conversation_id, org_id, employee_id, task_id, " +
  "agent_run_id, role, kind, channel, content, ui_parts_json, request_id, " +
  "external_message_id, commit_seq, created_at, updated_at " +
  "FROM messages WHERE message_id = ?";

const SELECT_BY_CONVERSATION_SQL =
  "SELECT message_id, conversation_id, org_id, employee_id, task_id, " +
  "agent_run_id, role, kind, channel, content, ui_parts_json, request_id, " +
  "external_message_id, commit_seq, created_at, updated_at " +
  "FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, message_id ASC";

// Resolve an existing logical row by its dedupe keys WITHIN a conversation. The
// partial unique indexes guarantee at most one row per (conversation, key).
const SELECT_EXISTING_BY_REQUEST_SQL =
  "SELECT message_id, created_at FROM messages " +
  "WHERE conversation_id = ? AND request_id = ?";

const SELECT_EXISTING_BY_EXTERNAL_SQL =
  "SELECT message_id, created_at FROM messages " +
  "WHERE conversation_id = ? AND external_message_id = ?";

// INSERT ... ON CONFLICT(message_id) UPDATE — the live projection flushes the
// same assistant message id repeatedly as parts finalize, so re-upsert by id
// overwrites content/parts (created_at is preserved, updated_at advances).
const UPSERT_BY_ID_SQL =
  "INSERT INTO messages " +
  "(message_id, conversation_id, org_id, employee_id, task_id, agent_run_id, " +
  " role, kind, channel, content, ui_parts_json, request_id, " +
  " external_message_id, commit_seq, created_at, updated_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(message_id) DO UPDATE SET " +
  "  conversation_id = excluded.conversation_id, " +
  "  org_id = excluded.org_id, " +
  "  employee_id = excluded.employee_id, " +
  "  task_id = excluded.task_id, " +
  "  agent_run_id = excluded.agent_run_id, " +
  "  role = excluded.role, " +
  "  kind = excluded.kind, " +
  "  channel = excluded.channel, " +
  "  content = excluded.content, " +
  "  ui_parts_json = excluded.ui_parts_json, " +
  "  request_id = excluded.request_id, " +
  "  external_message_id = excluded.external_message_id, " +
  "  commit_seq = excluded.commit_seq, " +
  "  updated_at = excluded.updated_at";

// UPDATE an existing logical row (resolved by request/external id) in place,
// preserving its message_id and created_at.
const UPDATE_BY_ID_SQL =
  "UPDATE messages SET " +
  "  org_id = ?, employee_id = ?, task_id = ?, agent_run_id = ?, " +
  "  role = ?, kind = ?, channel = ?, content = ?, ui_parts_json = ?, " +
  "  request_id = ?, external_message_id = ?, commit_seq = ?, updated_at = ? " +
  "WHERE message_id = ?";

type UpsertByIdBind = [
  string, // message_id
  string, // conversation_id
  string, // org_id
  string | null, // employee_id
  string | null, // task_id
  string | null, // agent_run_id
  string, // role
  string, // kind
  string, // channel
  string, // content
  string, // ui_parts_json
  string | null, // request_id
  string | null, // external_message_id
  number | null, // commit_seq
  string, // created_at
  string, // updated_at
];

type UpdateByIdBind = [
  string, // org_id
  string | null, // employee_id
  string | null, // task_id
  string | null, // agent_run_id
  string, // role
  string, // kind
  string, // channel
  string, // content
  string, // ui_parts_json
  string | null, // request_id
  string | null, // external_message_id
  number | null, // commit_seq
  string, // updated_at
  string, // message_id (WHERE)
];

function parseRow(row: MessageDbRow): Result<LocalMessageRow, HarnessError> {
  let uiParts: unknown;
  try {
    uiParts = JSON.parse(row.ui_parts_json);
  } catch (caught) {
    return err({
      kind: "programmer_error",
      message: `corrupt messages.ui_parts_json at ${row.message_id}: ${
        caught instanceof Error ? caught.message : String(caught)
      }`,
    });
  }
  const candidate = {
    messageId: row.message_id,
    conversationId: row.conversation_id,
    orgId: row.org_id,
    employeeId: row.employee_id,
    taskId: row.task_id,
    agentRunId: row.agent_run_id,
    role: row.role,
    kind: row.kind,
    channel: row.channel,
    content: row.content,
    uiParts,
    requestId: row.request_id,
    externalMessageId: row.external_message_id,
    commitSeq: row.commit_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  const parsed = LocalMessageRowSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first
        ? first.path.map((p) => (typeof p === "number" ? p : String(p)))
        : [],
      message: `corrupt messages row at ${row.message_id}: ${
        first ? first.message : "invalid row"
      }`,
    });
  }
  return ok(parsed.data);
}

export interface CreateSqliteMessageStoreOptions {
  readonly store: SqliteStore;
  /** Override the wall clock (tests inject a deterministic ISO timestamp). */
  readonly now?: () => string;
}

export function createSqliteMessageStore(
  options: CreateSqliteMessageStoreOptions,
): LocalMessageStore {
  const { store } = options;
  const now = options.now ?? ((): string => new Date().toISOString());

  const selectByIdStmt = store.prepare<[string], MessageDbRow>(SELECT_BY_ID_SQL);
  const selectByConversationStmt = store.prepare<[string], MessageDbRow>(
    SELECT_BY_CONVERSATION_SQL,
  );
  const selectExistingByRequestStmt = store.prepare<
    [string, string],
    ExistingIdRow
  >(SELECT_EXISTING_BY_REQUEST_SQL);
  const selectExistingByExternalStmt = store.prepare<
    [string, string],
    ExistingIdRow
  >(SELECT_EXISTING_BY_EXTERNAL_SQL);
  const upsertByIdStmt = store.prepare<UpsertByIdBind, unknown>(UPSERT_BY_ID_SQL);
  const updateByIdStmt = store.prepare<UpdateByIdBind, unknown>(UPDATE_BY_ID_SQL);

  async function upsertFinalizedMessage(
    input: UpsertFinalizedMessageInput,
  ): Promise<Result<void, HarnessError>> {
    const timestamp = now();
    const employeeId = input.employeeId ?? null;
    const taskId = input.taskId ?? null;
    const agentRunId = input.agentRunId ?? null;
    const channel = input.channel ?? DEFAULT_CHANNEL;
    const requestId = input.requestId ?? null;
    const externalMessageId = input.externalMessageId ?? null;
    const commitSeq = input.commitSeq ?? null;
    const createdAt = input.createdAt ?? timestamp;
    const updatedAt = input.updatedAt ?? timestamp;

    let uiPartsJson: string;
    try {
      uiPartsJson = JSON.stringify(input.uiParts);
    } catch (caught) {
      return err({
        kind: "validation_error",
        path: ["uiParts"],
        message: `uiParts not JSON-serializable: ${
          caught instanceof Error ? caught.message : String(caught)
        }`,
      });
    }

    try {
      store.transaction((_tx: SqliteTx) => {
        // 1. Resolve an existing logical row by its dedupe keys. The partial
        //    unique indexes guarantee at most one match per (conversation, key).
        const existing =
          requestId !== null
            ? selectExistingByRequestStmt.get(input.conversationId, requestId)
            : externalMessageId !== null
              ? selectExistingByExternalStmt.get(
                  input.conversationId,
                  externalMessageId,
                )
              : undefined;

        if (existing !== undefined && existing.message_id !== input.messageId) {
          // A different message_id already owns this dedupe key — update it in
          // place so the logical message lands exactly once (id stays stable).
          updateByIdStmt.run(
            input.orgId,
            employeeId,
            taskId,
            agentRunId,
            input.role,
            input.kind,
            channel,
            input.content,
            uiPartsJson,
            requestId,
            externalMessageId,
            commitSeq,
            updatedAt,
            existing.message_id,
          );
          return;
        }

        // 2. UPSERT by message_id (the common path: same assistant message id
        //    re-flushed as parts finalize).
        upsertByIdStmt.run(
          input.messageId,
          input.conversationId,
          input.orgId,
          employeeId,
          taskId,
          agentRunId,
          input.role,
          input.kind,
          channel,
          input.content,
          uiPartsJson,
          requestId,
          externalMessageId,
          commitSeq,
          createdAt,
          updatedAt,
        );
      });
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, {
          op: "message_store.upsertFinalizedMessage",
        }),
      );
    }
    return ok(undefined);
  }

  async function listByConversation(
    conversationId: string,
  ): Promise<Result<readonly LocalMessageRow[], HarnessError>> {
    let rows: readonly MessageDbRow[];
    try {
      rows = selectByConversationStmt.all(conversationId);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, {
          op: "message_store.listByConversation",
        }),
      );
    }
    const out: LocalMessageRow[] = [];
    for (const row of rows) {
      const parsed = parseRow(row);
      if (parsed.isErr()) return err(parsed.error);
      out.push(parsed.value);
    }
    return ok(out);
  }

  async function getById(
    messageId: string,
  ): Promise<Result<LocalMessageRow | null, HarnessError>> {
    let row: MessageDbRow | undefined;
    try {
      row = selectByIdStmt.get(messageId);
    } catch (caught) {
      return err(
        toStorageHarnessError(caught, { op: "message_store.getById" }),
      );
    }
    if (row === undefined) return ok(null);
    const parsed = parseRow(row);
    if (parsed.isErr()) return err(parsed.error);
    return ok(parsed.value);
  }

  return { upsertFinalizedMessage, listByConversation, getById };
}
