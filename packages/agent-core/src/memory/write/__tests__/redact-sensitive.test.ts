import { describe, expect, it } from "vitest";
import { containsSensitiveData } from "../redact-sensitive.js";

describe("containsSensitiveData", () => {
  it("flags OpenAI/Anthropic-shaped keys (sk-...)", () => {
    const result = containsSensitiveData(
      "the key is sk-abc123DEF456ghi789JKL012",
    );
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("openai_anthropic_key");
  });

  it("flags Slack tokens (xoxb-/xoxp-/...)", () => {
    const bot = containsSensitiveData("token=xoxb-1234567890-abcdef");
    expect(bot.hit).toBe(true);
    expect(bot.matched).toContain("slack_token");

    const user = containsSensitiveData("xoxp-9999999999-abcde");
    expect(user.hit).toBe(true);
    expect(user.matched).toContain("slack_token");
  });

  it("flags AWS access key ids (AKIA...)", () => {
    const result = containsSensitiveData("aws=AKIAIOSFODNN7EXAMPLE");
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("aws_access_key_id");
  });

  it("flags AWS access key ids regardless of case", () => {
    const result = containsSensitiveData("aws=akiaiosfodnn7example");
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("aws_access_key_id");
  });

  it("flags JWTs (eyJ... three segments)", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" +
      ".eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ" +
      ".SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const result = containsSensitiveData(`auth: ${jwt}`);
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("jwt");
  });

  it("flags PEM private key headers", () => {
    const result = containsSensitiveData(
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----",
    );
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("pem_private_key");
  });

  it("flags GitHub personal access tokens (ghp_...)", () => {
    const result = containsSensitiveData(
      "git push https://ghp_abcdefghijklmnopqrst@github.com/foo/bar",
    );
    expect(result.hit).toBe(true);
    expect(result.matched).toContain("github_pat");
  });

  it("flags modern GitHub token prefixes", () => {
    const tokens = [
      "github_pat_abcdefghijklmnopqrst_ABCDEFGHIJKLMNOPQRST",
      "gho_abcdefghijklmnopqrst",
      "ghu_abcdefghijklmnopqrst",
      "ghs_abcdefghijklmnopqrst",
      "ghr_abcdefghijklmnopqrst",
    ];

    for (const token of tokens) {
      const result = containsSensitiveData(`token=${token}`);
      expect(result.hit).toBe(true);
      expect(result.matched).toContain("github_pat");
    }
  });

  it("does not flag plain text", () => {
    const result = containsSensitiveData(
      "Alice runs sales ops and prefers Slack to email.",
    );
    expect(result.hit).toBe(false);
    expect(result.matched).toHaveLength(0);
  });

  it("does not echo the matched substring", () => {
    const secret = "sk-abc123DEF456ghi789JKL012";
    const result = containsSensitiveData(`leaked: ${secret}`);
    expect(result.hit).toBe(true);
    // The pattern name leaks; the secret itself must not.
    for (const name of result.matched) {
      expect(name).not.toContain(secret);
    }
  });

  it("collects multiple distinct hits", () => {
    const result = containsSensitiveData(
      "AKIAIOSFODNN7EXAMPLE and ghp_abcdefghijklmnopqrst together",
    );
    expect(result.matched).toEqual(
      expect.arrayContaining(["aws_access_key_id", "github_pat"]),
    );
  });
});
