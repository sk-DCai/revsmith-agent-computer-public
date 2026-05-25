// Context assembly interface (Phase 04 surface; passthrough in this phase).
//
// Per docs/phases/working/PHASE_04_WORKING.md (Chunk 5), Phase 04 ships only
// the named interface and Zod input/result schemas for `assembleContext`.
// Concrete behavior (`compactMessages`, `truncateToolArgs`,
// `summarizeHistory`, `offloadHistory`, token estimation) is owned by Phase
// 10. We expose hook ports here so Phase 10 can fill them without re-shaping
// the public boundary.
//
// At the harness layer messages are opaque (`unknown`) so this code stays
// agnostic to AI SDK 6 message shapes. `preserveToolPairs` is the only
// structural helper that does peek at message shape and it is a separate
// module with its own typed `HarnessMessage` interface.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { AgentRunIdSchema } from "../runtime/run-config.js";

export const AssembleContextInputSchema = z.object({
  agentRunId: AgentRunIdSchema,
  messages: z.array(z.unknown()).max(10000),
  maxBytes: z.number().int().positive().optional(),
  maxMessages: z.number().int().positive().optional(),
});

export type AssembleContextInput = z.infer<typeof AssembleContextInputSchema>;

export const AssembleContextResultSchema = z.object({
  messages: z.array(z.unknown()),
  droppedMessageCount: z.number().int().nonnegative(),
  droppedByteCount: z.number().int().nonnegative(),
  historyOffloaded: z.boolean(),
});

// We expose `messages` as ReadonlyArray on the public type because hooks may
// return frozen arrays and we never mutate the assembled list at this layer.
// The Zod schema keeps `z.array(z.unknown())` so runtime parsing of plain
// arrays still succeeds.
export type AssembleContextResult = Omit<
  z.infer<typeof AssembleContextResultSchema>,
  "messages"
> & {
  readonly messages: ReadonlyArray<unknown>;
};

export interface AssembleContextHooks {
  readonly compactMessages?: (
    messages: ReadonlyArray<unknown>,
    limits: { readonly maxBytes?: number; readonly maxMessages?: number },
  ) => ReadonlyArray<unknown>;
  readonly truncateToolArgs?: (
    messages: ReadonlyArray<unknown>,
  ) => ReadonlyArray<unknown>;
  // `summarizeHistory` and `offloadHistory` are declared here so Phase 10
  // can wire the compaction pipeline without changing the public boundary.
  // They are NOT invoked by Phase 04 - see comment in `assembleContext`.
  readonly summarizeHistory?: (
    messages: ReadonlyArray<unknown>,
  ) => Promise<{ summary: string; offloadedRefIds: string[] }>;
  readonly offloadHistory?: (
    messages: ReadonlyArray<unknown>,
  ) => Promise<{ offloadedRefIds: string[] }>;
}

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

/**
 * Validates the input shape and applies any provided synchronous compaction
 * hooks in order: `compactMessages` then `truncateToolArgs`. The async
 * hooks (`summarizeHistory`, `offloadHistory`) are intentionally NOT invoked
 * here - real compaction policy is owned by Phase 10 and will plug those
 * ports in once token estimation lands. When no hooks are provided, the
 * function returns the input messages verbatim with zero drop counts and
 * `historyOffloaded: false`.
 */
export async function assembleContext(
  input: unknown,
  hooks?: AssembleContextHooks,
): Promise<Result<AssembleContextResult, HarnessError>> {
  const parsed = AssembleContextInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid assemble-context input",
    });
  }

  const limits = {
    ...(parsed.data.maxBytes === undefined ? {} : { maxBytes: parsed.data.maxBytes }),
    ...(parsed.data.maxMessages === undefined
      ? {}
      : { maxMessages: parsed.data.maxMessages }),
  };

  let messages: ReadonlyArray<unknown> = parsed.data.messages;

  if (hooks?.compactMessages !== undefined) {
    messages = hooks.compactMessages(messages, limits);
  }

  if (hooks?.truncateToolArgs !== undefined) {
    messages = hooks.truncateToolArgs(messages);
  }

  return ok({
    messages,
    droppedMessageCount: 0,
    droppedByteCount: 0,
    historyOffloaded: false,
  });
}
