// SqliteStore: thin primitive around `better-sqlite3` that keeps callers off
// the concrete vendor class. Owns connection lifecycle, pragmas, and the
// transaction wrapper. Port adapters (Chunks 3-6) build on this primitive.
//
// DP-05-a (LOCKED): pinned to `better-sqlite3` 12.x. No fallback adapter.
// DP-05-f (LOCKED): every open applies `journal_mode=WAL`, `synchronous=NORMAL`,
// `foreign_keys=ON`, `busy_timeout=5000`.
// R7 (single-writer invariant): only the agent-host process opens this DB.
// The Electron renderer process MUST NOT open it; multi-window setups still
// share one agent-host child. Phase 14 must coordinate through agent-host IPC
// if another process ever needs read access.
// Note on async-ness: better-sqlite3 is synchronous; this module is
// synchronous too. The `Promise` return type on the Phase 04 port interfaces
// (LocalEventLedger, ProjectionQueuePort, ...) is a thin `async` wrapper
// added by the port adapters in Chunks 3-6, not here.

import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
// Vendor default import: better-sqlite3 declares `export = Database` (CJS-style)
// in @types/better-sqlite3. With `esModuleInterop` the default import is the
// canonical shape. Biome's `noDefaultExport` rule (overrides on this package's
// src) bans authoring default *exports*; it does not fire on default imports.
import Database from "better-sqlite3";
import { z } from "zod";
import {
  DEFAULT_LOCAL_STATE_FILENAME,
  resolveDbPath,
} from "./db-path.js";

// P5: `sqlite-vec` is loaded LAZILY (a synchronous `require` inside the open
// path), NOT a top-level `import`. The agent-host boot graph imports this module
// to answer `getStatus` quickly; pulling the `sqlite-vec` loader + its resolver
// into that static graph slowed the child-process boot past the 2s getStatus
// deadline (the P2 startup-drain failure mode). Resolving it lazily keeps boot
// fast — the cost (~12ms) is paid only when a store is actually opened.
interface SqliteVecLoader {
  load(db: { loadExtension(file: string, entrypoint?: string): void }): void;
}
let sqliteVecLoaderCache: SqliteVecLoader | null | undefined;
function loadSqliteVecLoader(): SqliteVecLoader | null {
  if (sqliteVecLoaderCache !== undefined) return sqliteVecLoaderCache;
  try {
    const req = createRequire(import.meta.url);
    sqliteVecLoaderCache = req("sqlite-vec") as SqliteVecLoader;
  } catch {
    sqliteVecLoaderCache = null;
  }
  return sqliteVecLoaderCache;
}

export const SqliteStoreOptionsSchema = z.object({
  dir: z.string().min(1, "dir is required"),
  filename: z.string().min(1).default(DEFAULT_LOCAL_STATE_FILENAME),
  readonly: z.boolean().default(false),
  // P5 (memory sync mirror): load the `sqlite-vec` extension after open so the
  // `memory_vec` vec0 virtual table (migration v4) can be created and queried.
  // Defaults true — the desktop always wants vector recall. Set false only for
  // legacy DBs/tests that predate the memory mirror and want to avoid the
  // native load (the migration runner still creates `memory_fts`/`memory_items`
  // regardless; only `memory_vec` requires the extension). A failed load is
  // surfaced via `vectorExtensionLoaded()` and never silently swallowed.
  loadVectorExtension: z.boolean().default(true),
});

export type SqliteStoreOptions = z.input<typeof SqliteStoreOptionsSchema>;

// We re-expose the vendor Statement TYPE only - never the runtime class - so
// later chunks (event ledger, ref store, etc.) can type their prepared
// statements without taking a transitive runtime dep on the concrete vendor
// surface. The `Database.Statement` namespace alias is from @types/better-sqlite3.
export type Statement<
  BindParameters extends unknown[] | object = unknown[],
  Result = unknown,
> = Database.Statement<BindParameters, Result>;

export interface SqliteTx {
  prepare<
    BindParameters extends unknown[] | object = unknown[],
    Result = unknown,
  >(
    sql: string,
  ): Statement<BindParameters, Result>;
  exec(sql: string): void;
}

export interface SqliteStore {
  isOpen(): boolean;
  /**
   * P5: whether the `sqlite-vec` extension loaded successfully on open. When
   * false, the `memory_vec` vector recall stream is unavailable (the FTS5
   * lexical floor still works); callers degrade to lexical-only recall. This is
   * the startup self-check surface (P5 doc Risk 1) — a packaged build that
   * cannot load the native extension reports false here rather than crashing.
   */
  vectorExtensionLoaded(): boolean;
  /**
   * Run `fn` inside a `BEGIN ... COMMIT`. Throws are propagated after rollback.
   * better-sqlite3 transactions are synchronous; `fn` must not return a
   * Promise — async work inside a transaction breaks atomicity.
   */
  transaction<T>(fn: (tx: SqliteTx) => T): T;
  prepare<
    BindParameters extends unknown[] | object = unknown[],
    Result = unknown,
  >(
    sql: string,
  ): Statement<BindParameters, Result>;
  /** Execute one or more SQL statements outside any transaction. For migrations. */
  exec(sql: string): void;
  close(): void;
}

/**
 * Open (or create) the local-state SQLite database at `<dir>/<filename>` and
 * return a thin store wrapper. Idempotent under repeated callers as long as
 * each call gets its own returned store; the underlying file is shared.
 */
export function createSqliteStore(options: SqliteStoreOptions): SqliteStore {
  const parsed = SqliteStoreOptionsSchema.parse(options);
  fs.mkdirSync(parsed.dir, { recursive: true });
  const dbPath = resolveDbPath({ dir: parsed.dir, filename: parsed.filename });
  // Ensure the parent dir of the filename exists too (in case filename has
  // path separators, though the default does not).
  const dbDir = path.dirname(dbPath);
  fs.mkdirSync(dbDir, { recursive: true });

  // Security H2 (Phase 05 review): restrict the containing directory to owner
  // access. Combined with the per-file chmod below this enforces
  // single-writer-process access (R7) at the filesystem layer on POSIX hosts.
  // chmod is a no-op on Windows; we ignore that case rather than branching.
  try {
    fs.chmodSync(dbDir, 0o700);
  } catch {
    // Non-POSIX FS or insufficient perms — not fatal; the parent dir is
    // typically `userData` which already has user-scoped perms on macOS.
  }

  const db = new Database(dbPath, { readonly: parsed.readonly });

  // Security H2: clamp the DB file itself to owner read/write. Applied even
  // for readonly opens so subsequent writers inherit safe perms when the file
  // is reopened read-write. WAL/SHM sidecar files inherit the directory's
  // umask; restricting the dir above protects them.
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch {
    // See above — non-fatal on non-POSIX FS.
  }

  // DP-05-f: crash-recovery pragmas. Order matters for `journal_mode`: WAL must
  // be set before the first write. `foreign_keys` must be reapplied per
  // connection (SQLite default is OFF even though the schema declares them).
  if (!parsed.readonly) {
    db.pragma("journal_mode = WAL");
  }
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  // P5 (memory sync mirror): load the `sqlite-vec` extension so the `memory_vec`
  // vec0 virtual table (migration v4) can be created + queried. We use the
  // vendor loader (`sqlite-vec` getLoadablePath → db.loadExtension) exactly as
  // its installed index.mjs documents — never a hand-rolled path. A failed load
  // (unsupported platform, missing native artifact in a packaged build) is
  // recorded, not thrown: the FTS5 lexical floor + the rest of local-state keep
  // working, and recall degrades to lexical-only (memory-and-tasks.md "the
  // lexical floor is always used; vector is additive, never a gate").
  let vectorLoaded = false;
  if (parsed.loadVectorExtension) {
    try {
      const loader = loadSqliteVecLoader();
      if (loader !== null) {
        loader.load(db);
        // Self-check (P5 doc Risk 1): prove the extension actually answers, not
        // just that loadExtension did not throw. `vec_version()` is a cheap
        // scalar the extension registers.
        const row = db.prepare("SELECT vec_version() AS v").get() as
          | { v: string }
          | undefined;
        vectorLoaded = typeof row?.v === "string" && row.v.length > 0;
      }
    } catch {
      // Non-fatal — see comment above. `vectorExtensionLoaded()` reports false.
      vectorLoaded = false;
    }
  }

  let closed = false;

  const tx: SqliteTx = {
    prepare(sql) {
      return db.prepare(sql);
    },
    exec(sql) {
      db.exec(sql);
    },
  };

  return {
    isOpen(): boolean {
      // db.open flips to false on close() per better-sqlite3 docs.
      return !closed && db.open;
    },
    vectorExtensionLoaded(): boolean {
      return vectorLoaded;
    },
    transaction<T>(fn: (handle: SqliteTx) => T): T {
      const runner = db.transaction((): T => fn(tx));
      return runner();
    },
    prepare<
      BindParameters extends unknown[] | object = unknown[],
      Result = unknown,
    >(sql: string): Statement<BindParameters, Result> {
      return db.prepare<BindParameters, Result>(sql);
    },
    exec(sql: string): void {
      db.exec(sql);
    },
    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
