// Phase 08 Chunk 2: prompt template registry.
//
// A `PromptTemplate` is a named, ordered list of fragment kind slots. The
// registry holds templates and returns immutable copies on read. The default
// `revsmith_default_employee` template captures the slot ordering used by
// apps/web's `buildAgentSystemPrompt` reference today (system rules → design
// system → tools → memory digest → running brief → active work → pending
// approvals → context tail). Disk loading of fragment text is out of scope per
// DP-08-h.

import { z } from "zod";
import {
  PromptFragmentKindSchema,
  type PromptFragmentKind,
} from "./prompt-fragment.js";

// Accepts snake_case or kebab-case template ids. The default seed
// `revsmith_default_employee` uses snake_case; downstream apps may prefer
// kebab-case for filename-style ids — both are allowed.
const TEMPLATE_ID_PATTERN = /^[a-z][a-z0-9_-]*$/;

const TEMPLATE_ID_MAX_CHARS = 128;
const TEMPLATE_DESCRIPTION_MAX_CHARS = 500;
const TEMPLATE_SLOTS_MAX = 32;

export const PromptTemplateSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(TEMPLATE_ID_MAX_CHARS)
      .regex(TEMPLATE_ID_PATTERN, {
        message:
          "template id must be lowercase letters/digits with underscores or hyphens",
      }),
    description: z.string().max(TEMPLATE_DESCRIPTION_MAX_CHARS).optional(),
    slots: z
      .array(PromptFragmentKindSchema)
      .min(1)
      .max(TEMPLATE_SLOTS_MAX)
      .refine((slots) => new Set(slots).size === slots.length, {
        message: "template slots must be unique",
      }),
  })
  .strict();

export type PromptTemplate = z.infer<typeof PromptTemplateSchema>;

/**
 * Default RevSmith employee prompt template. The slot order mirrors the
 * apps/web `buildAgentSystemPrompt` reference: system rules first, then design
 * system / template fragments, then tool introductions, then memory digest,
 * then running brief, then active work and pending approvals, with the
 * conversation context tail last so the freshest message context is closest to
 * the user turn.
 */
export const DEFAULT_EMPLOYEE_TEMPLATE: PromptTemplate = PromptTemplateSchema.parse(
  {
    id: "revsmith_default_employee",
    description:
      "Default RevSmith employee system-prompt template. Slots assembled in apps/web reference order.",
    slots: [
      "system_rules",
      "design_system",
      "tool_intro",
      "memory_digest",
      "running_brief",
      "active_work",
      "pending_approvals",
      "context_tail",
    ] as const satisfies readonly PromptFragmentKind[],
  },
);

export interface PromptRegistry {
  /**
   * Registers a new template. Throws (programmer error) when `template.id`
   * already exists in the registry.
   */
  readonly register: (template: PromptTemplate) => void;
  /**
   * Returns the validated template if registered, otherwise `undefined`.
   * Returned templates are frozen so callers cannot mutate slot order in
   * place.
   */
  readonly get: (id: string) => PromptTemplate | undefined;
  /**
   * Returns an immutable, id-sorted snapshot of all registered templates.
   */
  readonly list: () => readonly PromptTemplate[];
}

function freezeTemplate(template: PromptTemplate): PromptTemplate {
  // We deliberately return a fresh, frozen copy so callers cannot mutate
  // slots in place. The inferred `PromptTemplate.slots` is a mutable array
  // type at compile time; we still freeze it at runtime so attempted mutation
  // throws in strict mode.
  const slotsCopy = [...template.slots];
  Object.freeze(slotsCopy);
  const frozen: PromptTemplate = {
    id: template.id,
    slots: slotsCopy,
    ...(template.description !== undefined
      ? { description: template.description }
      : {}),
  };
  Object.freeze(frozen);
  return frozen;
}

/**
 * Creates a new {@link PromptRegistry}. When `initial` is supplied each entry
 * is validated and registered up-front; duplicate ids in the initial list throw
 * (programmer error). Registries are independent — call sites should treat the
 * default seed as a starting point and register product-specific templates as
 * needed.
 */
export function createPromptRegistry(
  initial?: readonly PromptTemplate[],
): PromptRegistry {
  const store = new Map<string, PromptTemplate>();

  function registerInternal(template: PromptTemplate): void {
    const parsed = PromptTemplateSchema.parse(template);
    if (store.has(parsed.id)) {
      throw new Error(
        `prompt-registry: template "${parsed.id}" is already registered`,
      );
    }
    store.set(parsed.id, freezeTemplate(parsed));
  }

  if (initial) {
    for (const template of initial) {
      registerInternal(template);
    }
  }

  return {
    register: registerInternal,
    get: (id: string) => store.get(id),
    list: () => {
      const entries = Array.from(store.values());
      entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return Object.freeze(entries) as readonly PromptTemplate[];
    },
  };
}
