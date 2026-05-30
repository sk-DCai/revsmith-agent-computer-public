import assert from "node:assert/strict";
import {
  SYNONYM_TABLE,
  buildLexicalQuery,
  expandTerms,
  stem,
  stripSecrets,
  tokenize,
  tokenizeAndStem,
} from "../src/memory-text/index";

// ---------------------------------------------------------------------------
// tokenize — determinism + boundary behavior
// ---------------------------------------------------------------------------

assert.deepEqual(tokenize(""), []);
assert.deepEqual(tokenize("Hello, World!"), ["hello", "world"]);
assert.deepEqual(tokenize("Q3 2026 budget"), ["q3", "2026", "budget"]);
// Single-char fragments (and the contraction tail) drop out.
assert.deepEqual(tokenize("don't a I"), ["don"]);
// Determinism: same input, same output, twice.
assert.deepEqual(tokenize("Acme Corp invoice #42"), tokenize("Acme Corp invoice #42"));
assert.deepEqual(tokenize("Acme Corp invoice #42"), ["acme", "corp", "invoice", "42"]);

// ---------------------------------------------------------------------------
// stem — ordered suffix rules, length guards
// ---------------------------------------------------------------------------

assert.equal(stem("invoices"), "invoice");
assert.equal(stem("running"), "runn"); // "ing" stripped (stem ≥ 3)
assert.equal(stem("classes"), "class");
assert.equal(stem("policies"), "policy"); // "ies" → "y"
assert.equal(stem("passes"), "pass");
assert.equal(stem("billed"), "bill");
assert.equal(stem("quickly"), "quick");
// Length guards: short words are left intact.
assert.equal(stem("is"), "is");
assert.equal(stem("ring"), "ring"); // stem would be "r" (< 3) → no strip
assert.equal(stem("bus"), "bus"); // plural "s" guard (stem "bu" < 3)
// Idempotence-ish: stemming a stem is stable.
assert.equal(stem(stem("invoices")), stem("invoices"));

// tokenizeAndStem preserves order
assert.deepEqual(tokenizeAndStem("Overdue invoices for clients"), [
  "overdue",
  "invoice",
  "for",
  "client",
]);

// ---------------------------------------------------------------------------
// synonyms — one-hop expansion, dedupe, order
// ---------------------------------------------------------------------------

assert.ok(Object.isFrozen(SYNONYM_TABLE));
// Original terms always come first, in input order.
const expanded = expandTerms(["customer", "invoice"]);
assert.equal(expanded[0], "customer");
assert.equal(expanded[1], "invoice");
// Synonyms appended after originals.
assert.ok(expanded.includes("client"));
assert.ok(expanded.includes("bill"));
// Dedupe: a term that is both an original and a synonym appears once.
const deduped = expandTerms(["customer", "client"]);
assert.equal(deduped.filter((t) => t === "client").length, 1);
assert.equal(deduped.filter((t) => t === "customer").length, 1);
// No transitive expansion: expanding "customer" pulls "client" but not
// "client"'s own synonyms beyond what "customer" already lists.
assert.deepEqual(expandTerms([]), []);
// Determinism.
assert.deepEqual(expandTerms(["deal"]), expandTerms(["deal"]));

// buildLexicalQuery: full pipeline determinism
const q1 = buildLexicalQuery("overdue invoices for our clients");
const q2 = buildLexicalQuery("overdue invoices for our clients");
assert.equal(q1, q2);
// stemmed + expanded: "invoices" → "invoice" → synonym "bill"
assert.ok(q1.split(" ").includes("invoice"));
assert.ok(q1.split(" ").includes("bill"));
assert.ok(q1.split(" ").includes("client"));

// ---------------------------------------------------------------------------
// stripSecrets — redacts high-risk shapes, idempotent
// ---------------------------------------------------------------------------

const withKey = "use key sk-proj-ABCDEFGH1234567890abcdef to call the API";
const strippedKey = stripSecrets(withKey);
assert.ok(!strippedKey.includes("sk-proj-ABCDEFGH1234567890abcdef"));
assert.ok(strippedKey.includes("[redacted]"));

assert.ok(!stripSecrets("ping bob@acme.com about it").includes("bob@acme.com"));
assert.ok(
  !stripSecrets("card 4111 1111 1111 1111 on file").includes("4111 1111 1111 1111"),
);
assert.ok(
  !stripSecrets("hmac a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6").includes(
    "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
  ),
);
// Ordinary B2B text is untouched.
const clean = "Acme prefers net-30 invoicing and a Q3 budget review";
assert.equal(stripSecrets(clean), clean);
// Idempotent: redacting twice is stable.
assert.equal(stripSecrets(strippedKey), strippedKey);

console.log("memory-text.test.ts: all assertions passed");
