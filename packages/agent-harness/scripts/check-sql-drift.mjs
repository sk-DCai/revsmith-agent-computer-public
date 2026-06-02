#!/usr/bin/env node
// T4 (SQL/const drift guard) — BUILD-TIME assertion.
//
// The local-state migration runner applies the inline `*_SCHEMA_SQL` consts in
// `src/local-state/sqlite/migrations/index.ts`; the sibling `NNNN_*.sql` files
// are the canonical, reviewable DDL. Their DDL MUST stay identical (comments
// may differ). Previously this was asserted ONLY in code comments — nothing
// failed if someone edited one side and not the other.
//
// This script is wired into the package `typecheck` script, so it runs in the
// normal CI path (`turbo run typecheck`) and `process.exit(1)`s on drift —
// failing the build, not just the test suite.
//
// It runs under plain `node` (no TS loader available to this package, matching
// the `packages/convex/scripts/convex-codegen.mjs` precedent). It therefore
// reads the inline consts out of `index.ts` SOURCE TEXT rather than importing
// the TS module; if the const layout in `index.ts` ever changes shape, this
// script fails loudly (which is the correct behaviour for a guard).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findSchemaDrift } from "../src/local-state/sqlite/migrations/sql-drift-check.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(
  here,
  "../src/local-state/sqlite/migrations",
);
const indexPath = path.join(migrationsDir, "index.ts");

// Each `.sql` file mapped to the exact name of the inline const in index.ts.
// This list mirrors SCHEMA_DDL_SOURCES in index.ts (kept in lockstep by this
// script's own "missing const" guard below).
const PAIRS = [
  { sqlFile: "0001_init.sql", constName: "INITIAL_SCHEMA_SQL" },
  { sqlFile: "0002_messages.sql", constName: "MESSAGES_SCHEMA_SQL" },
  { sqlFile: "0003_message_cursor.sql", constName: "MESSAGE_CURSOR_SCHEMA_SQL" },
  { sqlFile: "0004_projection_dead.sql", constName: "PROJECTION_DEAD_SCHEMA_SQL" },
];

function fail(lines) {
  process.stderr.write(`\n${lines.join("\n")}\n\n`);
  process.exit(1);
}

let indexSource;
try {
  indexSource = fs.readFileSync(indexPath, "utf8");
} catch (caught) {
  fail([
    `[check-sql-drift] cannot read ${indexPath}`,
    `  ${caught instanceof Error ? caught.message : String(caught)}`,
  ]);
}

/**
 * Extract the body of an `export const NAME = \`...\`;` template literal from
 * the index.ts source. Returns the raw string between the backticks.
 *
 * @param {string} source
 * @param {string} constName
 * @returns {string | null}
 */
function extractTemplateConst(source, constName) {
  const anchor = `export const ${constName} = \``;
  const start = source.indexOf(anchor);
  if (start === -1) {
    return null;
  }
  const bodyStart = start + anchor.length;
  const end = source.indexOf("`", bodyStart);
  if (end === -1) {
    return null;
  }
  return source.slice(bodyStart, end);
}

const pairs = [];
const errors = [];
for (const { sqlFile, constName } of PAIRS) {
  const inlineConst = extractTemplateConst(indexSource, constName);
  if (inlineConst === null) {
    errors.push(
      `[check-sql-drift] could not find inline const ${constName} ` +
        `(expected \`export const ${constName} = \\\`...\\\`\`) in index.ts. ` +
        `If you renamed or restructured it, update scripts/check-sql-drift.mjs ` +
        `and SCHEMA_DDL_SOURCES.`,
    );
    continue;
  }

  const sqlPath = path.join(migrationsDir, sqlFile);
  let sqlText;
  try {
    sqlText = fs.readFileSync(sqlPath, "utf8");
  } catch (caught) {
    errors.push(
      `[check-sql-drift] cannot read ${sqlFile}: ` +
        `${caught instanceof Error ? caught.message : String(caught)}`,
    );
    continue;
  }

  pairs.push({ sqlFile, sqlText, inlineConst });
}

if (errors.length > 0) {
  fail(errors);
}

const drift = findSchemaDrift(pairs);
if (drift.length > 0) {
  fail([
    `[check-sql-drift] ${drift.length} schema source(s) drifted:`,
    "",
    ...drift,
  ]);
}

process.stdout.write(
  `[check-sql-drift] OK — ${pairs.length} .sql/const schema pairs match.\n`,
);
