// T4 (SQL/const drift guard) — shared, dependency-free comparison logic.
//
// The runtime applies the inline `*_SCHEMA_SQL` consts from `index.ts`; the
// sibling `NNNN_*.sql` files are the canonical, reviewable DDL. Both sides are
// hand-maintained and carry their own (different) documentation comments, so
// they are deliberately NOT byte-identical as files. What MUST stay identical
// is the DDL itself. This module normalises a SQL string down to its DDL —
// stripping `--` line comments, trailing whitespace, and blank-line runs — so
// the two sources can be compared meaningfully.
//
// Kept as plain `.mjs` (no TS, no deps) so the build-time gate
// (`scripts/check-sql-drift.mjs`, run under plain `node` in the `typecheck`
// lane) and the Vitest defense-in-depth test can both import the SAME logic.

/**
 * Reduce a SQL string to its DDL for comparison:
 *  - drop `--` line comments (everything from `--` to end of line),
 *  - trim trailing whitespace on each line,
 *  - collapse runs of blank lines to a single newline,
 *  - trim leading/trailing whitespace.
 *
 * Note: `--` is treated as a comment start anywhere on a line. The schema DDL
 * here contains no string literals with a literal `--`, so this is safe; if a
 * future migration needs one, switch to a comment-aware tokenizer.
 *
 * @param {string} sql
 * @returns {string}
 */
export function normalizeDdl(sql) {
  return sql
    .split("\n")
    .map((line) => {
      const commentIdx = line.indexOf("--");
      const code = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
      return code.replace(/\s+$/g, "");
    })
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * Compare one `.sql` file against its inline const. Returns an actionable
 * message describing the FIRST diverging line if the normalised DDL differs,
 * or `null` if they match.
 *
 * @param {{ sqlFile: string, sqlText: string, inlineConst: string }} pair
 * @returns {string | null}
 */
export function compareSchemaPair({ sqlFile, sqlText, inlineConst }) {
  const fromSql = normalizeDdl(sqlText);
  const fromConst = normalizeDdl(inlineConst);
  if (fromSql === fromConst) {
    return null;
  }

  const sqlLines = fromSql.split("\n");
  const constLines = fromConst.split("\n");
  const max = Math.max(sqlLines.length, constLines.length);
  let firstDiff = -1;
  for (let i = 0; i < max; i += 1) {
    if (sqlLines[i] !== constLines[i]) {
      firstDiff = i;
      break;
    }
  }

  const detail =
    firstDiff === -1
      ? "(differs only in length)"
      : `first divergence at DDL line ${firstDiff + 1}:\n` +
        `    ${sqlFile.padEnd(24)} | ${JSON.stringify(sqlLines[firstDiff] ?? "<missing>")}\n` +
        `    inline const            | ${JSON.stringify(constLines[firstDiff] ?? "<missing>")}`;

  return (
    `SCHEMA DRIFT: ${sqlFile} and its inline const in ` +
    `migrations/index.ts have diverged.\n  ${detail}\n` +
    `  Fix: make the CREATE TABLE/INDEX DDL identical in both files ` +
    `(comments may differ, DDL may not), then re-run the check.`
  );
}

/**
 * Compare every (sqlFile, inlineConst) pair. Returns the list of drift
 * messages — empty means no drift.
 *
 * @param {ReadonlyArray<{ sqlFile: string, sqlText: string, inlineConst: string }>} pairs
 * @returns {string[]}
 */
export function findSchemaDrift(pairs) {
  const failures = [];
  for (const pair of pairs) {
    const msg = compareSchemaPair(pair);
    if (msg !== null) {
      failures.push(msg);
    }
  }
  return failures;
}
