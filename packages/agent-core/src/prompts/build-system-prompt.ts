// Phase 08 Chunk 2: pure system-prompt assembler.
//
// Consumes already-assembled `PromptFragment`s plus a `PromptTemplate` and
// returns the final system prompt string. No disk I/O — DP-08-h. Mirrors the
// control-character scrubbing intent of
// `apps/web/src/workflows/_lib/promptContextScrub.ts` so prompt-injection
// attempts via embedded control bytes are neutralized before the string ever
// reaches a model.

import { z } from "zod";
import {
  RuntimeIdentityContextSchema,
  type RuntimeIdentityContext,
} from "../employees/identity-context.js";
import {
  PromptFragmentSchema,
  type PromptFragment,
  type PromptFragmentKind,
} from "./prompt-fragment.js";
import {
  PromptTemplateSchema,
  type PromptTemplate,
} from "./prompt-registry.js";

const TEMPLATE_HEADER_MAX_CHARS = 2000;

const BuildSystemPromptOptionsSchema = z
  .object({
    templateHeader: z.string().max(TEMPLATE_HEADER_MAX_CHARS).optional(),
    scrubControlChars: z.boolean().optional(),
  })
  .strict();

export type BuildSystemPromptOptions = z.infer<
  typeof BuildSystemPromptOptionsSchema
>;

export interface BuildSystemPromptInput {
  readonly identity: RuntimeIdentityContext;
  readonly template: PromptTemplate;
  readonly fragments: Readonly<Record<PromptFragmentKind, PromptFragment | null>>;
  readonly options?: BuildSystemPromptOptions;
}

// Strips ASCII control characters (U+0000..U+001F and U+007F) EXCEPT for
// newline (U+000A) and tab (U+0009). We iterate codepoints rather than
// embedding raw control characters in a regex literal so the source file
// itself does not contain bytes that confuse downstream tooling. Goal is to
// prevent prompt injection via embedded control bytes.
function scrubControlCharacters(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) {
      out += text[i] ?? "";
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      continue;
    }
    out += text[i] ?? "";
  }
  return out;
}

/**
 * Builds the final system prompt string by iterating `template.slots` in
 * order, looking up the corresponding `PromptFragment` (skipping `null`s) and
 * concatenating fragment text with `\n\n` separators. The optional
 * `templateHeader` is prepended when supplied.
 *
 * Inputs are validated by Zod; invalid shapes throw (programmer error).
 * Defaults to scrubbing ASCII control characters from the assembled prompt.
 */
export function buildSystemPrompt(input: BuildSystemPromptInput): string {
  RuntimeIdentityContextSchema.parse(input.identity);
  const template = PromptTemplateSchema.parse(input.template);
  const options = BuildSystemPromptOptionsSchema.parse(input.options ?? {});

  const parts: string[] = [];
  if (options.templateHeader !== undefined) {
    const header = options.templateHeader.trim();
    if (header.length > 0) {
      parts.push(header);
    }
  }

  for (const slot of template.slots) {
    const fragment = input.fragments[slot];
    if (fragment === null || fragment === undefined) {
      continue;
    }
    const parsed = PromptFragmentSchema.parse(fragment);
    if (parsed.kind !== slot) {
      throw new Error(
        `buildSystemPrompt: fragment at slot "${slot}" has mismatching kind "${parsed.kind}"`,
      );
    }
    parts.push(parsed.text);
  }

  const joined = parts.join("\n\n");
  const scrubControlChars = options.scrubControlChars ?? true;
  const finalText = scrubControlChars
    ? scrubControlCharacters(joined)
    : joined;
  return finalText.trim();
}
