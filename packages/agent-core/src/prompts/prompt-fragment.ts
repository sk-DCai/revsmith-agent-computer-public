// Phase 08 Chunk 2: prompt fragment shape.
//
// A `PromptFragment` is a bounded, validated, prompt-visible piece of text
// produced by a pure builder. `buildSystemPrompt` consumes fragments in slot
// order to assemble the final system prompt string. Fragments never carry
// internal identifiers; identity flows to tools via experimental_context
// outside the prompt — see `apps/web/src/workflows/_lib/promptContextScrub.ts`
// for the reference scrubbing behavior we mirror in `build-system-prompt.ts`.

import { z } from "zod";

/**
 * Maximum number of characters allowed in a single fragment's `text` field.
 * Mirrors the soft caps used in apps/web (design system section, template
 * fragment) and prevents a single fragment from dominating the system prompt.
 */
export const PROMPT_FRAGMENT_TEXT_MAX_CHARS = 8000;

/**
 * Maximum number of tool names a `tool_intro` fragment may carry. The apps/web
 * tool list ships ~15–20 entries today; 64 leaves headroom without allowing
 * pathological prompts.
 */
export const PROMPT_FRAGMENT_TOOL_NAMES_MAX = 64;

/**
 * Maximum length of a single snake_case tool name in a `tool_intro` fragment.
 */
export const PROMPT_FRAGMENT_TOOL_NAME_MAX_CHARS = 128;

/**
 * Maximum non-negative integer for `itemCount`, `taskCount`,
 * `approvalCount` metadata fields. Matches the bounded list sizes downstream
 * builders enforce.
 */
export const PROMPT_FRAGMENT_COUNT_MAX = 64;

export const PromptFragmentKindSchema = z.enum([
  "system_rules",
  "tool_intro",
  "context_tail",
  "design_system",
  "memory_digest",
  "active_work",
  "pending_approvals",
  "running_brief",
]);

export type PromptFragmentKind = z.infer<typeof PromptFragmentKindSchema>;

const boundedText = z.string().min(1).max(PROMPT_FRAGMENT_TEXT_MAX_CHARS);

const toolNameSchema = z
  .string()
  .min(1)
  .max(PROMPT_FRAGMENT_TOOL_NAME_MAX_CHARS)
  .regex(/^[a-z][a-z0-9_]*$/, {
    message: "tool name must be snake_case (lowercase, digits, underscores)",
  });

const countSchema = z
  .number()
  .int()
  .min(0)
  .max(PROMPT_FRAGMENT_COUNT_MAX);

export const SystemRulesFragmentSchema = z.object({
  kind: z.literal("system_rules"),
  text: boundedText,
});

export const ToolIntroFragmentSchema = z.object({
  kind: z.literal("tool_intro"),
  text: boundedText,
  toolNames: z.array(toolNameSchema).max(PROMPT_FRAGMENT_TOOL_NAMES_MAX),
});

export const ContextTailFragmentSchema = z.object({
  kind: z.literal("context_tail"),
  text: boundedText,
});

export const DesignSystemFragmentSchema = z.object({
  kind: z.literal("design_system"),
  text: boundedText,
});

export const MemoryDigestFragmentSchema = z.object({
  kind: z.literal("memory_digest"),
  text: boundedText,
  itemCount: countSchema,
});

export const ActiveWorkFragmentSchema = z.object({
  kind: z.literal("active_work"),
  text: boundedText,
  taskCount: countSchema,
});

export const PendingApprovalsFragmentSchema = z.object({
  kind: z.literal("pending_approvals"),
  text: boundedText,
  approvalCount: countSchema,
});

export const RunningBriefFragmentSchema = z.object({
  kind: z.literal("running_brief"),
  text: boundedText,
});

export const PromptFragmentSchema = z.discriminatedUnion("kind", [
  SystemRulesFragmentSchema,
  ToolIntroFragmentSchema,
  ContextTailFragmentSchema,
  DesignSystemFragmentSchema,
  MemoryDigestFragmentSchema,
  ActiveWorkFragmentSchema,
  PendingApprovalsFragmentSchema,
  RunningBriefFragmentSchema,
]);

export type PromptFragment = z.infer<typeof PromptFragmentSchema>;
export type SystemRulesFragment = z.infer<typeof SystemRulesFragmentSchema>;
export type ToolIntroFragment = z.infer<typeof ToolIntroFragmentSchema>;
export type ContextTailFragment = z.infer<typeof ContextTailFragmentSchema>;
export type DesignSystemFragment = z.infer<typeof DesignSystemFragmentSchema>;
export type MemoryDigestFragment = z.infer<typeof MemoryDigestFragmentSchema>;
export type ActiveWorkFragment = z.infer<typeof ActiveWorkFragmentSchema>;
export type PendingApprovalsFragment = z.infer<
  typeof PendingApprovalsFragmentSchema
>;
export type RunningBriefFragment = z.infer<typeof RunningBriefFragmentSchema>;
