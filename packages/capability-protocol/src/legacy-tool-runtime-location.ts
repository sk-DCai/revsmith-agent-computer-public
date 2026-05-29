// Legacy runtime-location schema — canonical home (Phase 16 M1, re-home only).
//
// Moved from `packages/tool-types/src/runtime-location.ts` per
// `docs/contracts/deletion-inventory.md` row 20 (tool-types → agent-harness +
// capability-protocol: "Tool descriptor/result/event schemas move to owners").
// Pure runtime-location schemas belong to capability-protocol because they are
// a wire/protocol shape (a tool's required execution location), not harness
// execution code.
//
// capability-protocol's allowed dependency set is `[]` (see
// `.dependency-cruiser.cjs`), so this module imports nothing but `zod` and
// stays self-contained.
//
// These symbols were the single source of truth that the legacy
// `@revsmith/tool-types` package re-exported (thin forwarding shim) before that
// package was deleted in Phase 16 M2-c. capability-protocol is now their only
// home.

import { z } from "zod";

export const runtimeLocationValues = ["cloud", "desktop", "either"] as const;

export const runtimeLocationSchema = z.enum(runtimeLocationValues);

export type RuntimeLocation = z.infer<typeof runtimeLocationSchema>;

export interface RuntimeLocationPolicy {
  runtimeLocation: RuntimeLocation;
  requiresHumanPresent: boolean;
}
