// Harness-side hook descriptor.
//
// Phase 04 does NOT call the vendor `defineHook()` or `createHook()`. Those
// APIs require workflow context (the `"use workflow"` directive) and are
// invoked from the consumer file in Phase 08. This module only stores the
// descriptor (name + kind + payload schema) so:
//   - Tools / agent-core can pre-declare hooks they intend to create.
//   - Resume bridges can look up the payload schema for a given hook kind.
//   - Phase 08 will read `descriptor.name` + `descriptor.payloadSchema` and
//     pass them to the vendor `defineHook()` / `createHook()` inside its
//     workflow file.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { type HookKind } from "./hook-token.js";

export interface HarnessHookDef<TPayload> {
  readonly name: string;
  readonly kind: HookKind;
  readonly payloadSchema: z.ZodType<TPayload>;
  parse(input: unknown): Result<TPayload, HarnessError>;
}

export interface DefineHarnessHookArgs<TPayload> {
  readonly name: string;
  readonly kind: HookKind;
  readonly payloadSchema: z.ZodType<TPayload>;
}

function normalizePath(path: ReadonlyArray<PropertyKey>): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

export function defineHarnessHook<TPayload>(
  args: DefineHarnessHookArgs<TPayload>,
): HarnessHookDef<TPayload> {
  return {
    name: args.name,
    kind: args.kind,
    payloadSchema: args.payloadSchema,
    parse(input: unknown): Result<TPayload, HarnessError> {
      const parsed = args.payloadSchema.safeParse(input);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return err({
          kind: "validation_error",
          path: first ? normalizePath(first.path) : [],
          message: first ? first.message : "invalid hook payload",
        });
      }
      return ok(parsed.data);
    },
  };
}
