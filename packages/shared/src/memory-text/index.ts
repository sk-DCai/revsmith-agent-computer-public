// Shared memory text preprocessing (P4).
//
// Pure tokenizer/stemmer, B2B synonym expansion, and a minimal secret-stripping
// pass. One implementation reused by the Convex full-text floor now and the
// desktop SQLite FTS5 layer in P5, so query expansion agrees across surfaces.

export { stem, tokenize, tokenizeAndStem } from "./tokenize.js";
export { SYNONYM_TABLE, expandTerms } from "./synonyms.js";
export { stripSecrets } from "./strip-secrets.js";

import { tokenizeAndStem } from "./tokenize.js";
import { expandTerms } from "./synonyms.js";

/**
 * Build the lexical-floor query string for the BM25/full-text search index:
 * tokenize → stem → one-hop synonym expansion → join.
 *
 * This is the single entry point a recall caller uses so the Convex full-text
 * query and the (future) SQLite FTS5 query are derived identically. Returns a
 * space-joined string of expanded terms (the Convex `search` filter does its
 * own OR-over-words matching).
 */
export function buildLexicalQuery(rawQuery: string): string {
  const stemmed = tokenizeAndStem(rawQuery);
  const expanded = expandTerms(stemmed);
  return expanded.join(" ");
}
