// Vitest suite for SqliteStore (Chunk 1 — DP-05-h).
// Uses os.tmpdir + before/after each to spin up a fresh DB dir per test.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqliteStore, type SqliteStore } from "../sqlite-store.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "revsmith-sqlite-store-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function freshStore(): SqliteStore {
  return createSqliteStore({ dir: tmpDir });
}

describe("createSqliteStore", () => {
  it("opens a database file and reports isOpen", () => {
    const store = freshStore();
    try {
      expect(store.isOpen()).toBe(true);
      const dbFile = path.join(tmpDir, "revsmith-local-state.sqlite");
      expect(fs.existsSync(dbFile)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("enables WAL journal mode by default", () => {
    const store = freshStore();
    try {
      // Touch the DB so WAL files materialize.
      store.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
      store.exec("INSERT INTO t (id) VALUES (1);");
      const dbFile = path.join(tmpDir, "revsmith-local-state.sqlite");
      // WAL mode creates a `-wal` sidecar after the first write.
      expect(fs.existsSync(`${dbFile}-wal`)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("rolls back the transaction when the callback throws", () => {
    const store = freshStore();
    try {
      store.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
      expect(() => {
        store.transaction((tx) => {
          tx.prepare<[number], unknown>("INSERT INTO t (id) VALUES (?)").run(1);
          throw new Error("boom");
        });
      }).toThrow(/boom/);
      const rows = store
        .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM t")
        .all();
      expect(rows[0]?.count).toBe(0);
    } finally {
      store.close();
    }
  });

  it("commits the transaction when the callback succeeds", () => {
    const store = freshStore();
    try {
      store.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
      store.transaction((tx) => {
        tx.prepare<[number], unknown>("INSERT INTO t (id) VALUES (?)").run(1);
        tx.prepare<[number], unknown>("INSERT INTO t (id) VALUES (?)").run(2);
      });
      const rows = store
        .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM t")
        .all();
      expect(rows[0]?.count).toBe(2);
    } finally {
      store.close();
    }
  });

  it("returns usable prepared statements with bound parameters", () => {
    const store = freshStore();
    try {
      store.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);");
      store
        .prepare<[string, string], unknown>("INSERT INTO kv (k, v) VALUES (?, ?)")
        .run("alpha", "1");
      const stmt = store.prepare<[string], { v: string }>(
        "SELECT v FROM kv WHERE k = ?",
      );
      const row = stmt.get("alpha");
      expect(row?.v).toBe("1");
    } finally {
      store.close();
    }
  });

  it("reports isOpen=false after close and tolerates a second close", () => {
    const store = freshStore();
    store.close();
    expect(store.isOpen()).toBe(false);
    // Second close must not throw.
    expect(() => store.close()).not.toThrow();
  });

  it("reopens an existing DB cleanly", () => {
    const first = freshStore();
    first.exec("CREATE TABLE t (id INTEGER PRIMARY KEY);");
    first.exec("INSERT INTO t (id) VALUES (42);");
    first.close();

    const second = freshStore();
    try {
      const row = second
        .prepare<[], { id: number }>("SELECT id FROM t WHERE id = 42")
        .get();
      expect(row?.id).toBe(42);
    } finally {
      second.close();
    }
  });

  it("creates the target directory if it does not exist yet", () => {
    const nested = path.join(tmpDir, "nested", "deeper");
    const store = createSqliteStore({ dir: nested });
    try {
      expect(fs.existsSync(nested)).toBe(true);
      expect(store.isOpen()).toBe(true);
    } finally {
      store.close();
    }
  });
});
