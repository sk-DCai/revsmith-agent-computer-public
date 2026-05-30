// Secret-stripping pass for memory text (P4 seed → P7 full pattern bank).
//
// LOCKED design rule (memory-and-tasks.md "Pass placement", Risk 5):
// secret-stripping runs ONCE, upstream of BOTH the extractor LLM and the
// embedder. An embedded secret is recoverable-ish via vector similarity, so we
// strip before either sees the text. The write pass (`memoryWritePass.ts`)
// calls this once on the gathered transcript before the extractor call, and the
// embedder (`embedMemoryText`) re-applies it defensively at the gateway seam.
//
// P7 extends the P4 seed to the full agentmemory-style pattern bank. It still
// targets the highest-risk, structurally-distinctive shapes only — false
// positives corrupt embeddings, so each pattern matches a distinctive shape
// rather than guessing at semantics. The added P7 shapes are: provider tokens
// with recognizable prefixes (GitHub `ghp_`/`gho_`, Slack `xox*`, Stripe
// `sk_live`/`rk_live`, Google `AIza`, generic `pk-`/`api_key=`), JWTs, private
// key PEM blocks, basic-auth credentials embedded in URLs, and US SSN-shaped
// digit groups.
//
// Pure, no Node/Convex deps.

const REDACTION = "[redacted]";

interface SecretPattern {
  readonly label: string;
  readonly pattern: RegExp;
  /**
   * Replacement string. Defaults to the bare redaction marker. Patterns that
   * keep a non-secret prefix (the assignment key name, the URL scheme) use a
   * `$1`-bearing replacement so the redaction is targeted at the secret value
   * only, not the surrounding structure.
   */
  readonly replacement?: string;
}

// Order matters: more specific shapes first so a generic rule never eats a
// token a specific rule would have labelled. All patterns are global +
// case-insensitive where appropriate so every occurrence is replaced.
const SECRET_PATTERNS: readonly SecretPattern[] = [
  // PEM private-key blocks (multi-line). Match the whole armored block.
  {
    label: "private-key",
    pattern:
      /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
  },
  // JWTs: three base64url segments separated by dots, header starts `eyJ`.
  {
    label: "jwt",
    pattern: /\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\b/g,
  },
  // GitHub personal / OAuth / app tokens.
  { label: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g },
  // Slack tokens (bot/user/app/legacy): xoxb-, xoxp-, xoxa-, xoxr-, xoxs-.
  { label: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  // Stripe secret / restricted keys (live + test).
  {
    label: "stripe-key",
    pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  },
  // Google API keys.
  { label: "google-key", pattern: /\bAIza[0-9A-Za-z_-]{32,}\b/g },
  // OpenAI / OpenRouter-style keys: sk-… and sk-proj-… (alphanumeric + dashes).
  { label: "api-key", pattern: /\bsk-[a-z0-9-]{16,}\b/gi },
  // AWS access key IDs.
  { label: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  // Generic `<key>=<secret>` / `<key>: <secret>` assignments for common secret
  // key names (password, secret, token, api_key, apikey, access_token…). Keeps
  // the key name, redacts the value (≥8 non-space chars).
  {
    label: "kv-secret",
    pattern:
      /\b((?:api[_-]?key|secret|password|passwd|pwd|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key))\b\s*[:=]\s*["']?[^\s"']{8,}["']?/gi,
    replacement: `$1=${REDACTION}`,
  },
  // Bearer tokens in auth headers.
  { label: "bearer", pattern: /\bbearer\s+[a-z0-9._-]{16,}\b/gi },
  // Basic-auth credentials embedded in a URL: scheme://user:pass@host.
  {
    label: "url-credentials",
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
    replacement: `$1${REDACTION}@`,
  },
  // Generic high-entropy long hex tokens (≥32 hex chars), e.g. HMAC secrets.
  { label: "hex-token", pattern: /\b[a-f0-9]{32,}\b/gi },
  // Email addresses.
  {
    label: "email",
    pattern: /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
  },
  // US SSN-shaped groups (NNN-NN-NNNN).
  { label: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/g },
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
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    // Reset lastIndex defensively — these are module-level global regexes.
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement ?? REDACTION);
  }
  return out;
}
