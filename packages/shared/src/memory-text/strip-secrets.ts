// Minimal secret-stripping pass for memory text (P4).
//
// LOCKED design rule: secret-stripping runs once, upstream of BOTH the
// extractor LLM and the embedder. An embedded secret is recoverable-ish via
// vector similarity, so we strip before either sees the text.
//
// This is the *minimal* pass P4 ships — P7 owns the full pattern bank (ported
// from agentmemory's `stripPrivateData`). It catches the highest-risk,
// unambiguous shapes only: API keys, bearer tokens, emails, and long digit runs
// (card/account numbers). It is intentionally conservative — false positives
// here corrupt embeddings, so each pattern targets a structurally distinctive
// shape rather than guessing at semantics.
//
// Pure, no Node/Convex deps.

const REDACTION = "[redacted]";

interface SecretPattern {
  readonly label: string;
  readonly pattern: RegExp;
}

// Order matters: more specific shapes first so a generic rule never eats a
// token a specific rule would have labelled. All patterns are global +
// case-insensitive where appropriate so every occurrence is replaced.
const SECRET_PATTERNS: readonly SecretPattern[] = [
  // OpenAI / OpenRouter-style keys: sk-… and sk-proj-… (alphanumeric + dashes).
  { label: "api-key", pattern: /\bsk-[a-z0-9-]{16,}\b/gi },
  // AWS access key IDs.
  { label: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  // Bearer tokens in auth headers.
  { label: "bearer", pattern: /\bbearer\s+[a-z0-9._-]{16,}\b/gi },
  // Generic high-entropy long hex tokens (≥32 hex chars), e.g. HMAC secrets.
  { label: "hex-token", pattern: /\b[a-f0-9]{32,}\b/gi },
  // Email addresses.
  {
    label: "email",
    pattern: /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
  },
  // Long digit runs (13–19 digits) — card/account-number shaped. Allows spaces
  // or dashes between groups.
  {
    label: "digit-run",
    pattern: /\b(?:\d[ -]?){13,19}\b/g,
  },
];

/**
 * Replace recognizable secrets in `text` with a redaction marker. Returns the
 * cleaned string. Deterministic and idempotent (running twice yields the same
 * output, since the marker contains no secret-shaped substrings).
 */
export function stripSecrets(text: string): string {
  let out = text;
  for (const { pattern } of SECRET_PATTERNS) {
    // Reset lastIndex defensively — these are module-level global regexes.
    pattern.lastIndex = 0;
    out = out.replace(pattern, REDACTION);
  }
  return out;
}
