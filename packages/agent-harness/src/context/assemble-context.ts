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

import { type AssembleContextHooks } from "@revsmith/capability-protocol";
import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { AgentRunIdSchema } from "../runtime/run-config.js";

// The `AssembleContextHooks` interface is now DEFINED in the zod-only
// `@revsmith/capability-protocol` leaf (`context-hooks.ts`, W2-B2 boundary
// move) so agent-core's turn-loop consumes the hook ports from the leaf instead
// of through the harness bare barrel. Re-exported here so existing
// harness-internal importers and the harness barrel keep their import paths.
// The `assembleContext` MECHANICS + its zod input/result schemas stay below.
export type { AssembleContextHooks };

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

function normalizePath(
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

/**
 * Validates the input shape and applies compaction hooks in order:
 * 1. `compactMessages` (sync) — token-estimate-based truncation
 * 2. `truncateToolArgs` (sync) — stale tool arg truncation
 * 3. `summarizeHistory` OR `offloadHistory` (async) — Phase 10 compaction
 *
 * When no hooks are provided, the function returns the input messages verbatim
 * with zero drop counts and `historyOffloaded: false`.
 *
 * If `summarizeHistory` returns `offloadedMessageCount > 0`, a synthetic
 * system message containing the summary text is prepended to `messages`.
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

  // Async compaction: if summarizeHistory is provided, run it and inject the summary.
  let droppedMessageCount = 0;
  let droppedByteCount = 0;
  let historyOffloaded = false;

  if (hooks?.summarizeHistory !== undefined) {
    let summarizeResult: {
      summary: string;
      offloadedPath: string;
      offloadedMessageCount: number;
      offloadedByteCount: number;
    };
    try {
      summarizeResult = await hooks.summarizeHistory(messages);
    } catch (e) {
      return err({
        kind: "vendor_error",
        vendor: "ai_sdk",
        message: e instanceof Error ? e.message : "summarizeHistory hook threw",
      });
    }
    if (summarizeResult.offloadedMessageCount > 0) {
      messages = [
        { role: "system", content: summarizeResult.summary } as unknown,
        ...messages,
      ];
      droppedMessageCount = summarizeResult.offloadedMessageCount;
      droppedByteCount = summarizeResult.offloadedByteCount;
      historyOffloaded = true;
    }
  } else if (hooks?.offloadHistory !== undefined) {
    let offloadResult: {
      offloadedPath: string;
      offloadedMessageCount: number;
      offloadedByteCount: number;
    };
    try {
      offloadResult = await hooks.offloadHistory(messages);
    } catch (e) {
      return err({
        kind: "vendor_error",
        vendor: "ai_sdk",
        message: e instanceof Error ? e.message : "offloadHistory hook threw",
      });
    }
    if (offloadResult.offloadedMessageCount > 0) {
      droppedMessageCount = offloadResult.offloadedMessageCount;
      droppedByteCount = offloadResult.offloadedByteCount;
      historyOffloaded = true;
    }
  }

  return ok({
    messages,
    droppedMessageCount,
    droppedByteCount,
    historyOffloaded,
  });
}
