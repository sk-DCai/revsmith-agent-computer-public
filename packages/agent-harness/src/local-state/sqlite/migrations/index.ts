// Forward-only SQL migration runner for the local-state DB.
//
// DP-05-d (LOCKED): never DROP, never ALTER without a new NNNN_<name>.sql file.
// DP-05-h: tests use os.tmpdir + before/after each.
// R8 (first-run atomicity): each migration runs inside its own transaction,
// and the `_schema_migrations` row is written in the SAME transaction. If a
// migration throws partway, no rows are written and the next open retries
// cleanly against the original (empty) DB state.
// R9 (validation at the seam): every row Statement.all/iterate ever yields
// across this package must be Zod-validated by its caller before crossing the
// public port boundary - that includes the `_schema_migrations` reads here.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../../../runtime/errors.js";
import { toStorageHarnessError } from "../errors.js";
import type { SqliteStore } from "../sqlite-store.js";

export const LOCAL_STATE_SCHEMA_VERSION = 1;

export interface LocalStateMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const migrationsDir = path.dirname(fileURLToPath(import.meta.url));

function loadSql(filename: string): string {
  return fs.readFileSync(path.join(migrationsDir, filename), "utf8");
}

/**
 * Ordered, append-only migration list. To add a migration:
 *   1. Drop NNNN_<name>.sql in this directory.
 *   2. Append `{ version: N, name, sql: loadSql(...) }` here.
 *   3. Bump LOCAL_STATE_SCHEMA_VERSION.
 * Never reorder, never remove an entry.
 */
export const MIGRATIONS: readonly LocalStateMigration[] = [
  { version: 1, name: "init", sql: loadSql("0001_init.sql") },
];

const SchemaMigrationRowSchema = z.object({
  version: z.number().int().nonnegative(),
});

function ensureMigrationsTable(store: SqliteStore): void {
  store.exec(
    "CREATE TABLE IF NOT EXISTS _schema_migrations (" +
      "  version    INTEGER PRIMARY KEY," +
      "  applied_at TEXT NOT NULL" +
      ") WITHOUT ROWID;",
  );
}

function readAppliedVersions(store: SqliteStore): Set<number> {
  const stmt = store.prepare<[], unknown>(
    "SELECT version FROM _schema_migrations",
  );
  const rows = stmt.all();
  const applied = new Set<number>();
  for (const row of rows) {
    // R9: every row crossing back into TS lands gets Zod-validated; we never
    // `as` cast.
    const parsed = SchemaMigrationRowSchema.safeParse(row);
    if (!parsed.success) {
      throw new Error(
        `_schema_migrations row failed validation: ${parsed.error.message}`,
      );
    }
    applied.add(parsed.data.version);
  }
  return applied;
}

export interface RunMigrationsResult {
  readonly applied: number;
}

/**
 * Apply every pending migration in ascending version order. Idempotent: a
 * second call after a clean apply returns `{ applied: 0 }`. Each migration
 * runs in its own transaction; the `_schema_migrations` row is inserted in
 * the SAME transaction so partial state is impossible.
 */
export function runMigrations(
  store: SqliteStore,
): Result<RunMigrationsResult, HarnessError> {
  try {
    ensureMigrationsTable(store);
    const applied = readAppliedVersions(store);
    let appliedCount = 0;
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      store.transaction((tx) => {
        tx.exec(migration.sql);
        const insert = tx.prepare<[number, string], unknown>(
          "INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)",
        );
        insert.run(migration.version, new Date().toISOString());
      });
      appliedCount += 1;
    }
    return ok({ applied: appliedCount });
  } catch (caught) {
    return err(toStorageHarnessError(caught, { op: "runMigrations" }));
  }
}
