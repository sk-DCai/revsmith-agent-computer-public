// Token estimation for context compaction.
// Uses a char-based heuristic (chars / 4 ≈ tokens) by default.
// Accepts an optional injected Tokenizer for exact counting.

export const CHARS_PER_TOKEN = 4;

export interface Tokenizer {
  countTokens(text: string): number;
}

export function defaultTokenizer(): Tokenizer {
  return {
    countTokens: (t: string): number => Math.ceil(t.length / CHARS_PER_TOKEN),
  };
}

export function estimateTokens(
  messages: ReadonlyArray<unknown>,
  tokenizer?: Tokenizer,
): number {
  const tok = tokenizer ?? defaultTokenizer();
  let total = 0;
  for (const message of messages) {
    let serialized: string;
    try {
      serialized = JSON.stringify(message);
    } catch {
      serialized = "[unserializable]";
    }
    total += tok.countTokens(serialized);
  }
  return total;
}
