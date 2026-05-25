// Sensitive-data guard for memory writes.
//
// Rationale (Phase 07 Chunk 5): we explicitly REJECT writes that look like
// secrets rather than redacting-and-writing. Redaction is lossy and silently
// commits altered user/agent intent to durable storage; rejection forces the
// caller to fix the source. The patterns below intentionally err toward
// false positives — durable memory is the wrong storage for any secret-like
// blob, even one that turns out to be a non-secret.
//
// The function never returns the matched substring. We surface only the
// pattern name so logs and error envelopes do not echo the secret back.

interface SensitivePattern {
  readonly name: string;
  readonly pattern: RegExp;
}

const SENSITIVE_PATTERNS: readonly SensitivePattern[] = [
  // OpenAI/Anthropic-shaped keys: `sk-` then 20+ url-safe chars.
  { name: "openai_anthropic_key", pattern: /sk-[A-Za-z0-9_-]{20,}/u },
  // Slack tokens: xoxb-, xoxp-, xoxa-, xoxr-, xoxs-.
  { name: "slack_token", pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/u },
  // AWS access key id: AKIA + 16 base32-ish chars. Case-insensitive so the
  // guard fires on `akia...`, `Akia...`, etc. — real keys are uppercase but
  // free-form prose may reference them in mixed case.
  { name: "aws_access_key_id", pattern: /AKIA[0-9A-Z]{16}/iu },
  // JWT: three base64-url segments separated by dots; head starts with `eyJ`.
  {
    name: "jwt",
    pattern: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/u,
  },
  // PEM private key header (RSA, EC, generic, etc.).
  {
    name: "pem_private_key",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  },
  // GitHub token family: classic PATs, fine-grained PATs, OAuth/app tokens.
  {
    name: "github_pat",
    pattern: /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/u,
  },
];

export interface SensitiveDetectionResult {
  readonly hit: boolean;
  readonly matched: readonly string[];
}

/**
 * Detect common secret-like patterns in free text. Returns the names of
 * patterns that hit; the matched substring itself is never returned.
 */
export function containsSensitiveData(
  content: string,
): SensitiveDetectionResult {
  const matched: string[] = [];
  for (const { name, pattern } of SENSITIVE_PATTERNS) {
    if (pattern.test(content)) {
      matched.push(name);
    }
  }
  return { hit: matched.length > 0, matched: Object.freeze(matched.slice()) };
}
