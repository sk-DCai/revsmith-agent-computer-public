// Bridge between hooks and the event log.
//
// The chunk-2 `events/event-types.ts` defines the minimal append-only payloads
// the event log persists for `interrupt.created` / `interrupt.resumed`. The
// schemas in this file are the harness-side hook API surface and are a
// superset of those event-log payloads. They carry the fields the resume
// bridge needs (actor, decisionKind, createdAt) before the event is appended
// to the ledger.
//
// `redactToolArgsForDisplay` enforces the interrupt-contract rule:
//   "Interrupt payloads must be display-safe; raw tool args are redacted or
//    summarized."
// Tools must run their raw args through this redactor before constructing an
// `InterruptCreatedPayload`. The redactor is intentionally conservative:
//   - long strings -> `"<truncated:N>"`.
//   - keys matching /token|secret|key|password|authorization|bearer/i -> `"<redacted>"`.
//   - depth > maxDepth -> `"<truncated:depth>"`.
//   - circular refs -> `"<circular>"`.
//   - numbers/booleans/null pass through.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import { redactValueForDisplay } from "../runtime/redaction.js";
import { HookKindSchema, HookTokenSchema } from "./hook-token.js";

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_STRING_LEN = 200;

const DecisionKindSchema = z.enum(["allow", "deny", "edit"]);

const ActorSchema = z.object({
  id: z.string().min(1),
});

export const InterruptCreatedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  kind: HookKindSchema,
  hookToken: HookTokenSchema,
  displaySafePayload: z.unknown(),
  createdAt: z.string().datetime(),
});

export type InterruptCreatedPayload = z.infer<typeof InterruptCreatedPayloadSchema>;

export const InterruptResumedPayloadSchema = z.object({
  interruptId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  actor: ActorSchema,
  decisionKind: DecisionKindSchema.optional(),
});

export type InterruptResumedPayload = z.infer<typeof InterruptResumedPayloadSchema>;

function normalizePath(path: ReadonlyArray<PropertyKey>): ReadonlyArray<string | number> {
  return path.map((p) => (typeof p === "number" ? p : String(p)));
}

export function redactToolArgsForDisplay(
  args: unknown,
  maxDepth: number = DEFAULT_MAX_DEPTH,
  maxStringLen: number = DEFAULT_MAX_STRING_LEN,
): unknown {
  return redactValueForDisplay(args, { maxDepth, maxStringLen });
}

export interface BuildInterruptCreatedPayloadArgs {
  readonly interruptId: string;
  readonly kind: z.infer<typeof HookKindSchema>;
  readonly hookToken: z.infer<typeof HookTokenSchema>;
  readonly rawPayload: unknown;
  readonly createdAt?: string;
  readonly maxDepth?: number;
  readonly maxStringLen?: number;
}

export function buildInterruptCreatedPayload(
  args: BuildInterruptCreatedPayloadArgs,
): Result<InterruptCreatedPayload, HarnessError> {
  const displaySafePayload = redactToolArgsForDisplay(
    args.rawPayload,
    args.maxDepth,
    args.maxStringLen,
  );
  const candidate = {
    interruptId: args.interruptId,
    kind: args.kind,
    hookToken: args.hookToken,
    displaySafePayload,
    createdAt: args.createdAt ?? new Date().toISOString(),
  };
  const parsed = InterruptCreatedPayloadSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? normalizePath(first.path) : [],
      message: first ? first.message : "invalid interrupt-created payload",
    });
  }
  return ok(parsed.data);
}
