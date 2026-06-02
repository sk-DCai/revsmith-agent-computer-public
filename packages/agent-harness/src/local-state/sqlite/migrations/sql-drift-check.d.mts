// Type declarations for the dependency-free `sql-drift-check.mjs` drift
// comparator. The implementation is plain `.mjs` so the build-time gate
// (`scripts/check-sql-drift.mjs`, run under plain `node`) and the Vitest test
// can share one copy of the logic; these types let the `.ts` test consume it.

export interface SchemaPair {
  readonly sqlFile: string;
  readonly sqlText: string;
  readonly inlineConst: string;
}

/** Reduce a SQL string to its DDL: drop `--` comments, trim, collapse blanks. */
export function normalizeDdl(sql: string): string;

/**
 * Compare one `.sql` file against its inline const. Returns an actionable
 * drift message, or `null` when the normalised DDL matches.
 */
export function compareSchemaPair(pair: SchemaPair): string | null;

/** Compare every pair; returns the list of drift messages (empty = no drift). */
export function findSchemaDrift(pairs: readonly SchemaPair[]): string[];
