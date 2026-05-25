// Hook kind enum and opaque hook-token brand for the agent harness.
//
// `HookKind` matches the canonical set in `docs/contracts/interrupt-contract.md`
// and the `InterruptKindSchema` enum in `events/event-types.ts`. Hook tokens are
// execution metadata (vendor-issued by Workflow SDK at `createHook()` time) and
// must never be used as product identity. The branded type keeps the harness
// from accidentally accepting an arbitrary string where a vendor-issued token
// is required.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";

export const HookKindSchema = z.enum([
  "approval",
  "user_input",
  "connection_required",
  "desktop_required",
  "external_event",
]);

export type HookKind = z.infer<typeof HookKindSchema>;

export const HookTokenSchema = z.string().min(1).brand<"HookToken">();

export type HookToken = z.infer<typeof HookTokenSchema>;

export function hookToken(s: string): Result<HookToken, HarnessError> {
  const parsed = HookTokenSchema.safeParse(s);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? first.path.map((p) => (typeof p === "number" ? p : String(p))) : [],
      message: first ? first.message : "invalid hook token",
    });
  }
  return ok(parsed.data);
}
