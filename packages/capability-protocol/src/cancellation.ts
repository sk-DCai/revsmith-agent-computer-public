// Cancel-reason value schema (pure zod, zero runtime deps).
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): re-homed DOWN from
// `@revsmith/agent-harness` (`runtime/cancellation.ts`) into the zod-only
// `capability-protocol` leaf because the `AgentRunEvent` union (moved here in
// the same slice) references `CancelReasonSchema` via `RunCancelledPayload`.
// Only the PURE value schema moves; the `CancellationToken` interface and the
// `createCancellationToken` runtime factory stay in the harness (they carry an
// `AbortController`/runtime concern, not a zod value), and the harness
// `runtime/cancellation.ts` re-exports this schema so its importers are
// unaffected.

import { z } from "zod";

export const CancelReasonSchema = z.enum([
  "user_aborted",
  "timeout",
  "shutdown",
  "tool_error",
  "external",
]);

export type CancelReason = z.infer<typeof CancelReasonSchema>;
