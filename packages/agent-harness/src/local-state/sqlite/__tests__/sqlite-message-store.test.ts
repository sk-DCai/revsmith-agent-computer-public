// Vitest suite for the SQLite-backed `LocalMessageStore` (P1 — message
// persistence rebuild). Runs against a real SQLite file under os.tmpdir() per
// DP-05-h. Mirrors the sqlite-event-ledger.test.ts structure.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpsertFinalizedMessageInput } from "../../local-message-store.js";
import { runMigrations } from "../migrations/index.js";
import { createSqliteMessageStore } from "../sqlite-message-store.js";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

let tmpDir: string;
let store: SqliteStore;
let seq = 0;

function nowFactory(): () => string {
  // Deterministic, strictly-increasing timestamps so ordering is stable.
  return () => {
    seq += 1;
    return `2026-05-30T00:00:${String(seq).padStart(2, "0")}.000Z`;
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-msg-"));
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

function baseInput(
  overrides: Partial<UpsertFinalizedMessageInput> = {},
): UpsertFinalizedMessageInput {
  return {
    messageId: "m_1",
    conversationId: "conv_1",
    orgId: "org_1",
    role: "assistant",
    kind: "chat",
    content: "hello",
    uiParts: [{ type: "text", text: "hello" }],
    ...overrides,
  };
}

describe("createSqliteMessageStore", () => {
  it("round-trips a row including uiParts via getById", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    const upsert = await sut.upsertFinalizedMessage(
      baseInput({
        uiParts: [
          { type: "text", text: "hi" },
          { type: "tool-web_search", state: "output-available", output: { x: 1 } },
        ],
      }),
    );
    expect(upsert.isOk()).toBe(true);

    const got = await sut.getById("m_1");
    expect(got.isOk()).toBe(true);
    if (got.isOk()) {
      const row = got.value;
      expect(row).not.toBeNull();
      expect(row?.messageId).toBe("m_1");
      expect(row?.conversationId).toBe("conv_1");
      expect(row?.role).toBe("assistant");
      expect(row?.channel).toBe("dashboard"); // default applied
      expect(row?.content).toBe("hello");
      expect(row?.uiParts).toEqual([
        { type: "text", text: "hi" },
        { type: "tool-web_search", state: "output-available", output: { x: 1 } },
      ]);
      // Insert-only model: no rev/tombstone fields exist on the row.
      expect("rev" in (row as object)).toBe(false);
    }
  });

  it("returns null for an unknown id", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    const got = await sut.getById("missing");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("UPSERTs by message_id: re-flushing the same id overwrites content/parts", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(baseInput({ content: "partial" }));
    await sut.upsertFinalizedMessage(
      baseInput({
        content: "partial + final",
        uiParts: [{ type: "text", text: "partial + final" }],
      }),
    );
    const list = await sut.listByConversation("conv_1");
    expect(list.isOk()).toBe(true);
    if (list.isOk()) {
      expect(list.value.length).toBe(1);
      expect(list.value[0]?.content).toBe("partial + final");
    }
  });

  it("collapses on (conversationId, requestId) even under a different message_id", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    // First write a local row with a local uuid id + a requestId.
    await sut.upsertFinalizedMessage(
      baseInput({ messageId: "local_uuid", requestId: "ui:abc", content: "v1" }),
    );
    // A second write for the SAME requestId but a DIFFERENT message_id (e.g. the
    // Convex Id echoing back through sync) must update the existing row, not
    // create a second.
    const second = await sut.upsertFinalizedMessage(
      baseInput({ messageId: "convex_id", requestId: "ui:abc", content: "v2" }),
    );
    expect(second.isOk()).toBe(true);

    const list = await sut.listByConversation("conv_1");
    expect(list.isOk()).toBe(true);
    if (list.isOk()) {
      expect(list.value.length).toBe(1);
      const row = list.value[0];
      // The original message_id is preserved; only content advances.
      expect(row?.messageId).toBe("local_uuid");
      expect(row?.content).toBe("v2");
      expect(row?.requestId).toBe("ui:abc");
    }
  });

  it("collapses on (conversationId, externalMessageId) even under a different message_id", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(
      baseInput({
        messageId: "wa_local",
        externalMessageId: "wamid.123",
        channel: "whatsapp",
        content: "v1",
      }),
    );
    await sut.upsertFinalizedMessage(
      baseInput({
        messageId: "wa_synced",
        externalMessageId: "wamid.123",
        channel: "whatsapp",
        content: "v2",
      }),
    );
    const list = await sut.listByConversation("conv_1");
    expect(list.isOk() && list.value.length).toBe(1);
    if (list.isOk()) {
      expect(list.value[0]?.messageId).toBe("wa_local");
      expect(list.value[0]?.externalMessageId).toBe("wamid.123");
    }
  });

  it("allows the same requestId across different conversations (partial unique index is per-conversation)", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(
      baseInput({ messageId: "a", conversationId: "conv_1", requestId: "ui:x" }),
    );
    const second = await sut.upsertFinalizedMessage(
      baseInput({ messageId: "b", conversationId: "conv_2", requestId: "ui:x" }),
    );
    expect(second.isOk()).toBe(true);
    const c1 = await sut.listByConversation("conv_1");
    const c2 = await sut.listByConversation("conv_2");
    expect(c1.isOk() && c1.value.length).toBe(1);
    expect(c2.isOk() && c2.value.length).toBe(1);
  });

  it("orders listByConversation by created_at ascending", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(
      baseInput({ messageId: "m_a", role: "user", content: "first" }),
    );
    await sut.upsertFinalizedMessage(
      baseInput({ messageId: "m_b", role: "assistant", content: "second" }),
    );
    await sut.upsertFinalizedMessage(
      baseInput({ messageId: "m_c", role: "user", content: "third" }),
    );
    const list = await sut.listByConversation("conv_1");
    expect(list.isOk()).toBe(true);
    if (list.isOk()) {
      expect(list.value.map((r) => r.content)).toEqual([
        "first",
        "second",
        "third",
      ]);
    }
  });

  it("persists optional fields (employeeId, taskId, agentRunId, commitSeq)", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(
      baseInput({
        employeeId: "emp_1",
        taskId: "task_1",
        agentRunId: "run_1",
        commitSeq: 3,
      }),
    );
    const got = await sut.getById("m_1");
    expect(got.isOk()).toBe(true);
    if (got.isOk() && got.value) {
      expect(got.value.employeeId).toBe("emp_1");
      expect(got.value.taskId).toBe("task_1");
      expect(got.value.agentRunId).toBe("run_1");
      expect(got.value.commitSeq).toBe(3);
    }
  });

  it("defaults omitted optional fields to null", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(baseInput());
    const got = await sut.getById("m_1");
    if (got.isOk() && got.value) {
      expect(got.value.employeeId).toBeNull();
      expect(got.value.taskId).toBeNull();
      expect(got.value.agentRunId).toBeNull();
      expect(got.value.requestId).toBeNull();
      expect(got.value.externalMessageId).toBeNull();
      expect(got.value.commitSeq).toBeNull();
    }
  });

  it("returns a validation_error when reading back a row with a corrupt role (Zod at the seam)", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(baseInput());
    // Corrupt the role directly in SQLite to a value outside the role enum.
    store
      .prepare("UPDATE messages SET role = 'bogus' WHERE message_id = 'm_1'")
      .run();
    const got = await sut.getById("m_1");
    expect(got.isErr()).toBe(true);
    if (got.isErr()) {
      expect(got.error.kind).toBe("validation_error");
    }
  });

  it("returns a programmer_error when ui_parts_json is not valid JSON", async () => {
    const sut = createSqliteMessageStore({ store, now: nowFactory() });
    await sut.upsertFinalizedMessage(baseInput());
    store
      .prepare("UPDATE messages SET ui_parts_json = '{not json' WHERE message_id = 'm_1'")
      .run();
    const got = await sut.getById("m_1");
    expect(got.isErr()).toBe(true);
    if (got.isErr()) {
      expect(got.error.kind).toBe("programmer_error");
    }
  });
});
