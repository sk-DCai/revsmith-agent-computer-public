// B2B synonym table for memory query expansion (P4).
//
// The lexical/BM25 floor expands a query with a small, controlled vocabulary so
// that "client" also matches "customer", "invoice" matches "bill", etc. This is
// the same table desktop FTS5 (P5) will reuse, so it lives in `@revsmith/shared`
// and stays pure.
//
// The table is symmetric in intent but stored as a directed adjacency map for
// clarity. `expandTerms` walks one hop only (no transitive expansion) to keep
// the expanded set small and predictable — transitive closure over a synonym
// graph quickly over-broadens recall.

/**
 * Directed term → synonyms map. Keys and values are already
 * lowercase/stemmed-agnostic single tokens. Multi-word phrases are out of scope
 * for v1 (the extractor emits variant phrasings for those).
 *
 * Frozen so no caller can mutate the shared vocabulary at runtime.
 */
export const SYNONYM_TABLE: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    customer: ["client", "account", "buyer"],
    client: ["customer", "account"],
    account: ["customer", "client"],
    invoice: ["bill", "receipt"],
    bill: ["invoice"],
    deal: ["opportunity", "contract"],
    opportunity: ["deal"],
    lead: ["prospect"],
    prospect: ["lead"],
    meeting: ["call", "sync"],
    call: ["meeting"],
    revenue: ["sales", "income"],
    sales: ["revenue"],
    price: ["pricing", "cost", "rate"],
    pricing: ["price", "cost"],
    cost: ["price", "expense"],
    refund: ["chargeback", "credit"],
    chargeback: ["refund", "dispute"],
    ship: ["deliver", "fulfill"],
    deliver: ["ship", "fulfill"],
    cancel: ["churn", "terminate"],
    churn: ["cancel"],
    renew: ["renewal", "extend"],
    renewal: ["renew"],
  });

/**
 * Expand a list of (already-tokenized) terms with one hop of synonyms.
 *
 * - Input order is preserved; synonyms are appended after the last original
 *   term in deterministic table order.
 * - The result is de-duplicated while preserving first-seen order, so the
 *   expansion is stable across surfaces.
 * - Lookup is case-insensitive on the raw token; callers should pass tokens as
 *   produced by `tokenize` (lowercase).
 */
export function expandTerms(terms: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const push = (term: string): void => {
    if (term.length === 0 || seen.has(term)) return;
    seen.add(term);
    ordered.push(term);
  };

  for (const term of terms) push(term);

  // Synonyms appended after all originals so expansion never reorders the
  // user's own terms (which carry the most signal).
  for (const term of terms) {
    const synonyms = SYNONYM_TABLE[term];
    if (!synonyms) continue;
    for (const synonym of synonyms) push(synonym);
  }

  return Object.freeze(ordered);
}
