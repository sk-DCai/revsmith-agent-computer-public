// Shared, pure text preprocessing for memory retrieval (P4).
//
// One implementation so Convex full-text query expansion and P5's SQLite FTS5
// agree on what a "token" is. No Node/Convex deps — runs identically in a
// Convex action, the desktop renderer, and a unit test.
//
// Determinism is a hard requirement: the same input string must always produce
// the same token list, in the same order, on every surface. Tests in
// `packages/shared/test/memory-text.test.ts` lock this.

/**
 * Lowercase, split on any non-alphanumeric run, and drop empty fragments.
 *
 * Apostrophes are treated as separators (so "don't" → ["don", "t"]); the
 * single-char fragment is dropped by the length filter below, matching how a
 * typical FTS5 unicode61 tokenizer behaves on contractions. We keep digits so
 * B2B identifiers like "q3" or "2026" survive.
 */
export function tokenize(text: string): readonly string[] {
  if (text.length === 0) return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length >= 2);
}

// A small, deterministic English suffix stemmer. This is intentionally NOT a
// full Porter stemmer — Porter's edge cases (e.g. "ies" → "i") create
// false-merge noise on short B2B tokens, and the exact algorithm would have to
// be byte-identical between TS and the SQLite layer. A handful of ordered,
// well-understood suffix rules are easier to keep in lockstep across surfaces
// and are good enough for synonym/query expansion.
//
// Rules are applied in order; the first whose guard passes wins. Each rule only
// fires when the resulting stem keeps a minimum length, so we never strip a
// short word down to noise (e.g. "is" stays "is", not "i").

interface StemRule {
  readonly suffix: string;
  readonly replacement: string;
  readonly minStemLength: number;
}

const STEM_RULES: readonly StemRule[] = [
  { suffix: "sses", replacement: "ss", minStemLength: 2 },
  { suffix: "ies", replacement: "y", minStemLength: 1 },
  // Sibilant plurals genuinely add "es": class→classes, box→boxes,
  // church→churches. Strip the whole "es" only for these endings so the stem
  // matches the singular.
  { suffix: "ches", replacement: "ch", minStemLength: 1 },
  { suffix: "shes", replacement: "sh", minStemLength: 1 },
  { suffix: "xes", replacement: "x", minStemLength: 1 },
  { suffix: "zes", replacement: "z", minStemLength: 1 },
  { suffix: "ing", replacement: "", minStemLength: 3 },
  { suffix: "edly", replacement: "", minStemLength: 3 },
  { suffix: "ed", replacement: "", minStemLength: 3 },
  { suffix: "ly", replacement: "", minStemLength: 3 },
  // Plain plural "s" — also collapses "invoices"→"invoice" since the trailing
  // "e" is part of the singular stem. Runs after the sibilant "…es" rules above
  // so it never mis-strips "classes"/"boxes".
  { suffix: "s", replacement: "", minStemLength: 3 },
];

/**
 * Reduce a single token to its stem using the ordered suffix rules above.
 * Pure and deterministic. Input is assumed already lowercased (as produced by
 * {@link tokenize}); callers passing raw text should lowercase first.
 */
export function stem(token: string): string {
  for (const rule of STEM_RULES) {
    if (!token.endsWith(rule.suffix)) continue;
    const stemLength = token.length - rule.suffix.length;
    if (stemLength < rule.minStemLength) continue;
    return token.slice(0, stemLength) + rule.replacement;
  }
  return token;
}

/** Tokenize then stem each token. Order is preserved. */
export function tokenizeAndStem(text: string): readonly string[] {
  return tokenize(text).map(stem);
}
