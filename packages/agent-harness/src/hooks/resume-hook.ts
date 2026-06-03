// Harness-side resume policy wrapper.
//
// Phase 04 does NOT call a durable-runtime resume primitive directly. That call
// is bound by the active host/runtime integration because it requires the
// durable wait implementation to be live. This module ships the policy layer
// that runs BEFORE the vendor/runtime call:
//   1. Payload is validated against the hook's declared schema.
//   2. Idempotency key is checked against the caller-provided `seenKeys` set;
//      duplicates short-circuit with `ok({ resumed: false })`.
//   3. Validated payload is handed to the injected `handler` which is
//      responsible for the actual `resumeHook(token, payload)` vendor call.
//
// Per `interrupt-contract.md`:
//   - Resuming validates payload shape, actor authority, and idempotency key.
//   - Denied approvals return typed failures; they do not throw.
//
// Actor authority is supplied verbatim to the handler; the host is responsible
// for authorization checks (Phase 09 approval policy / agent-core).

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import type { HarnessHookDef } from "./define-hook.js";
import type { HookToken } from "./hook-token.js";

export interface ResumeHookHandler {
  (args: {
    readonly hookToken: HookToken;
    readonly payload: unknown;
    readonly actor: { readonly id: string };
    readonly idempotencyKey: string;
  }): Promise<Result<{ resumed: boolean }, HarnessError>>;
}

export interface ResumeHarnessHookArgs<TPayload> {
  readonly hook: HarnessHookDef<TPayload>;
  readonly hookToken: HookToken;
  readonly payload: unknown;
  readonly actor: { readonly id: string };
  readonly idempotencyKey: string;
  // In-process idempotency dedupe. Phase 05+ will persist this; for now the
  // caller owns lifecycle of the set.
  readonly seenKeys: Set<string>;
  readonly handler: ResumeHookHandler;
}

export async function resumeHarnessHook<TPayload>(
  args: ResumeHarnessHookArgs<TPayload>,
): Promise<Result<{ resumed: boolean }, HarnessError>> {
  const parsed = args.hook.parse(args.payload);
  if (parsed.isErr()) {
    return err(parsed.error);
  }

  // Idempotency: if we've already accepted this key, short-circuit. We add to
  // the set BEFORE calling the handler so concurrent invocations with the
  // same key in the same process do not both call through.
  if (args.seenKeys.has(args.idempotencyKey)) {
    return ok({ resumed: false });
  }
  args.seenKeys.add(args.idempotencyKey);

  const resumed = await args.handler({
    hookToken: args.hookToken,
    payload: parsed.value,
    actor: args.actor,
    idempotencyKey: args.idempotencyKey,
  });
  if (resumed.isErr()) {
    args.seenKeys.delete(args.idempotencyKey);
  }
  return resumed;
}
