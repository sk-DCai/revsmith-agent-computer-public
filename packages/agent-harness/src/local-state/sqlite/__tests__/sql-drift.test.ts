// T4 (SQL/const drift guard) — defense-in-depth test.
//
// The authoritative gate is the build-time `scripts/check-sql-drift.mjs`
// (wired into the package `typecheck` script, so it fails the build in CI even
// if the test suite is skipped). This test is the second line of defence: it
// imports the REAL inline consts from `index.ts` (no source-text extraction)
// and compares them to the `.sql` files using the SAME shared normaliser the
// build script uses, so a drift can never be merged green.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MIGRATIONS,
  SCHEMA_DDL_SOURCES,
} from "../migrations/index.js";
import {
  compareSchemaPair,
  normalizeDdl,
} from "../migrations/sql-drift-check.mjs";

const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../migrations",
);

function readSql(file: string): string {
  return fs.readFileSync(path.join(migrationsDir, file), "utf8");
}

describe("SQL/const drift guard", () => {
  it.each(SCHEMA_DDL_SOURCES)(
    "$sqlFile DDL is byte-identical (comment-normalised) to its inline const",
    ({ sqlFile, inlineConst }) => {
      const drift = compareSchemaPair({
        sqlFile,
        sqlText: readSql(sqlFile),
        inlineConst,
      });
      // A non-null message means drift; surface it as the assertion failure so
      // the actionable detail (which file/table/line) is visible in CI.
      expect(drift).toBeNull();
    },
  );

  it("every migration has a paired .sql/const source entry", () => {
    expect(SCHEMA_DDL_SOURCES.map((s) => s.version)).toEqual(
      MIGRATIONS.map((m) => m.version),
    );
  });

  it("each inline const exactly equals the migration it is registered under", () => {
    for (const source of SCHEMA_DDL_SOURCES) {
      const migration = MIGRATIONS.find((m) => m.version === source.version);
      expect(migration?.sql).toBe(source.inlineConst);
    }
  });

  it("detects an introduced DDL drift (sanity-checks the comparator)", () => {
    const sqlText = readSql("0003_message_cursor.sql");
    // Tamper the actual column DDL, not a comment.
    const tampered = sqlText.replace(
      "last_seq    INTEGER",
      "last_seq    TEXT",
    );
    expect(tampered).not.toBe(sqlText);
    const drift = compareSchemaPair({
      sqlFile: "0003_message_cursor.sql",
      sqlText: tampered,
      inlineConst: SCHEMA_DDL_SOURCES[2]?.inlineConst ?? "",
    });
    expect(drift).not.toBeNull();
    expect(drift).toContain("SCHEMA DRIFT");
    expect(drift).toContain("0003_message_cursor.sql");
  });

  it("ignores comment-only and blank-line differences (not drift)", () => {
    const sqlText = readSql("0003_message_cursor.sql");
    // Change ONLY a comment + add a blank line: must NOT be reported as drift.
    const commentOnly = `${sqlText.replace(
      "highest applied insert seq",
      "the highest applied insert sequence",
    )}\n\n`;
    const drift = compareSchemaPair({
      sqlFile: "0003_message_cursor.sql",
      sqlText: commentOnly,
      inlineConst: SCHEMA_DDL_SOURCES[2]?.inlineConst ?? "",
    });
    expect(drift).toBeNull();
  });

  it("normaliser strips comments and collapses blank lines", () => {
    const a = normalizeDdl("CREATE TABLE t (id TEXT); -- a comment\n\n\n");
    const b = normalizeDdl("\nCREATE TABLE t (id TEXT);\n");
    expect(a).toBe(b);
  });
});
