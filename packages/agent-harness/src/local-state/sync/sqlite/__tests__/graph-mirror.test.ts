// P7 — graph mirror tests. Runs against a real SQLite file under os.tmpdir().
//
// The entity graph mirrors four ORG-shared tables via `applyDelta` over the
// same delta path as memory (memory-and-tasks.md "Graph as the third RRF
// stream"). Covers: org-scoped apply for each graph kind, the apply rule
// (higher-rev wins, tombstone deletes), org-scoped listByScope, and the v6
// migration being idempotent.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LOCAL_STATE_SCHEMA_VERSION,
  runMigrations,
} from "../../../sqlite/migrations/index.js";
import {
  createSqliteStore,
  type SqliteStore,
} from "../../../sqlite/sqlite-store.js";
import type { ApplyDeltaRow } from "../../local-sync-store.js";
import { createSqliteSyncStore } from "../sqlite-sync-store.js";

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-graph-mirror-"));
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

function entityDelta(overrides: Partial<ApplyDeltaRow> = {}): ApplyDeltaRow {
  return {
    family: "graph",
    entityId: "ent_acme",
    scopeKey: "org_1",
    orgId: "org_1",
    rev: 1,
    deletedAt: null,
    requestId: null,
    payload: {
      kind: "entity",
      type: "customer",
      name: "Acme Corp",
      normalizedName: "acme",
      aliases: ["Acme"],
    },
    graph: {
      kind: "entity",
      type: "customer",
      name: "Acme Corp",
      normalizedName: "acme",
      aliases: ["Acme"],
      metadata: null,
    },
    ...overrides,
  };
}

describe("graph mirror — migration v6", () => {
  it("LOCAL_STATE_SCHEMA_VERSION is 6", () => {
    expect(LOCAL_STATE_SCHEMA_VERSION).toBe(6);
  });

  it("re-running migrations is idempotent (applied: 0 the second time)", () => {
    const again = runMigrations(store);
    expect(again.isOk()).toBe(true);
    if (again.isOk()) expect(again.value.applied).toBe(0);
  });

  it("creates the four graph tables", () => {
    const rows = store
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'graph_%'",
      )
      .all();
    const names = rows.map((r) => r.name).sort();
    expect(names).toEqual([
      "graph_entities",
      "graph_links",
      "graph_lookup",
      "graph_relations",
    ]);
  });
});

describe("graph mirror — applyDelta (org-scoped)", () => {
  it("inserts an entity row (cloud-origin pull)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.applyDelta("graph", [entityDelta({ rev: 1 })]);
    expect(res.isOk()).toBe(true);
    if (res.isOk()) expect(res.value.outcomes).toEqual(["inserted"]);

    const got = await sut.getRow("graph", "ent_acme");
    expect(got.isOk() && got.value?.rev).toBe(1);
    expect(got.isOk() && got.value?.scopeKey).toBe("org_1"); // org-scoped
  });

  it("higher rev overwrites; lower/equal rev is ignored", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("graph", [entityDelta({ rev: 1 })]);
    const up = await sut.applyDelta("graph", [
      entityDelta({
        rev: 2,
        payload: {
          kind: "entity",
          type: "customer",
          name: "Acme Corporation",
          normalizedName: "acme",
          aliases: ["Acme", "ACME"],
        },
        graph: {
          kind: "entity",
          type: "customer",
          name: "Acme Corporation",
          normalizedName: "acme",
          aliases: ["Acme", "ACME"],
          metadata: null,
        },
      }),
    ]);
    expect(up.isOk() && up.value.outcomes).toEqual(["updated"]);
    const stale = await sut.applyDelta("graph", [entityDelta({ rev: 1 })]);
    expect(stale.isOk() && stale.value.outcomes).toEqual(["ignored_stale"]);
    const got = await sut.getRow("graph", "ent_acme");
    expect(got.isOk() && got.value?.rev).toBe(2);
  });

  it("a tombstone (winning rev) deletes the row", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("graph", [entityDelta({ rev: 1 })]);
    const del = await sut.applyDelta("graph", [
      entityDelta({ rev: 2, deletedAt: 123 }),
    ]);
    expect(del.isOk() && del.value.outcomes).toEqual(["deleted"]);
    const got = await sut.getRow("graph", "ent_acme");
    expect(got.isOk() && got.value).toBeNull();
  });

  it("mirrors link + relation + lookup kinds and lists them org-scoped", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    await sut.applyDelta("graph", [entityDelta({ rev: 1 })]);
    await sut.applyDelta("graph", [
      {
        family: "graph",
        entityId: "link_1",
        scopeKey: "org_1",
        orgId: "org_1",
        rev: 1,
        deletedAt: null,
        requestId: null,
        payload: {
          kind: "link",
          memoryId: "mem_1",
          entityId: "ent_acme",
          relation: "about",
        },
        graph: {
          kind: "link",
          memoryId: "mem_1",
          entityId: "ent_acme",
          relation: "about",
          weight: 0.9,
        },
      },
    ]);
    await sut.applyDelta("graph", [
      {
        family: "graph",
        entityId: "rel_1",
        scopeKey: "org_1",
        orgId: "org_1",
        rev: 1,
        deletedAt: null,
        requestId: null,
        payload: {
          kind: "relation",
          fromEntityId: "ent_alice",
          toEntityId: "ent_acme",
          relation: "works_at",
          sourceMessageIds: ["m1", "m2"],
          stale: false,
        },
        graph: {
          kind: "relation",
          fromEntityId: "ent_alice",
          toEntityId: "ent_acme",
          relation: "works_at",
          weight: 0.33,
          sourceMessageIds: ["m1", "m2"],
          stale: false,
        },
      },
    ]);
    await sut.applyDelta("graph", [
      {
        family: "graph",
        entityId: "ent_acme", // lookup is keyed by entity id
        scopeKey: "org_1",
        orgId: "org_1",
        rev: 2,
        deletedAt: null,
        requestId: null,
        payload: {
          kind: "lookup",
          entries: [{ memoryId: "mem_1", weight: 0.9 }],
        },
        graph: {
          kind: "lookup",
          entries: [{ memoryId: "mem_1", weight: 0.9 }],
        },
      },
    ]);

    const listed = await sut.listByScope("graph", "org_1");
    expect(listed.isOk()).toBe(true);
    if (listed.isOk()) {
      const ids = listed.value.map((r) => r.entityId).sort();
      // entity + link + relation + lookup (lookup shares the entity id).
      expect(ids).toContain("link_1");
      expect(ids).toContain("rel_1");
      expect(ids).toContain("ent_acme");
    }
  });

  it("rejects a local graph upsert (graph is server-populated, downward-sync only)", async () => {
    const sut = createSqliteSyncStore({ store, now: nowFactory() });
    const res = await sut.upsertLocal({
      family: "graph",
      entityId: "ent_local",
      scopeKey: "org_1",
      orgId: "org_1",
      requestId: "req_1",
      payload: { kind: "entity" },
      // @ts-expect-error — graph fields exist but local upsert is disallowed.
      graph: { kind: "entity" },
    });
    expect(res.isErr()).toBe(true);
  });
});
