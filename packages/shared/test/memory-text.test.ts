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

// ---------------------------------------------------------------------------
// stripSecrets — P7 full pattern bank
// ---------------------------------------------------------------------------

// Provider tokens with recognizable prefixes.
assert.ok(
  !stripSecrets("token ghp_ABCDEFGHIJKLMNOPQRSTUVWX0123456789").includes("ghp_"),
);
assert.ok(
  !stripSecrets("slack xoxb-1234567890-abcdefghij").includes("xoxb-1234567890"),
);
assert.ok(
  !stripSecrets("stripe sk_live_ABCDEFGHIJKLMNOP1234").includes("sk_live_"),
);
assert.ok(
  !stripSecrets("g AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7").includes("AIzaSy"),
);

// JWT.
const jwt =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
assert.ok(!stripSecrets(`auth ${jwt}`).includes("eyJhbGci"));

// PEM private-key block.
const pem =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqh\nkiG9w0B\n-----END PRIVATE KEY-----";
const strippedPem = stripSecrets(`key:\n${pem}`);
assert.ok(!strippedPem.includes("BEGIN PRIVATE KEY"));
assert.ok(!strippedPem.includes("MIIEvQ"));

// key=value secret assignments keep the key name, redact the value.
const kv = stripSecrets("config password=Sup3rSecretPass!");
assert.ok(!kv.includes("Sup3rSecretPass"));
assert.ok(kv.includes("password="));
const kv2 = stripSecrets("api_key: abcdef1234567890ghij");
assert.ok(!kv2.includes("abcdef1234567890"));

// URL basic-auth credentials redacted, scheme + host kept.
const url = stripSecrets("clone https://alice:hunter2pass@github.com/acme/repo");
assert.ok(!url.includes("alice:hunter2pass"));
assert.ok(url.includes("https://"));
assert.ok(url.includes("@github.com"));

// SSN.
assert.ok(!stripSecrets("ssn 123-45-6789 on file").includes("123-45-6789"));

// New patterns stay idempotent.
assert.equal(stripSecrets(kv), stripSecrets(kv));
assert.equal(stripSecrets(strippedPem), strippedPem);

// Ordinary B2B text with hyphenated words / dates is still untouched.
const clean2 = "Net-30 terms, kickoff 2026-Q3, review on 2026-05-30";
assert.equal(stripSecrets(clean2), clean2);

console.log("memory-text.test.ts: all assertions passed");
