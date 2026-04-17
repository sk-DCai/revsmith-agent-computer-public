// Bridge → Convex event contracts. One Zod schema per event, discriminated
// by the top-level `type` literal.
//
// Consumers:
//   - apps/bridge: constructs and POSTs these to a Convex HTTP action.
//   - apps/web/convex/webhooks/bridge.ts (TBD): parses the incoming body with
//     `bridgeEventSchema` and dispatches to the matching `internal.*` mutation.
//
// Adding a new event:
//   1. Create a sibling `<event>.ts` with its Zod schema + inferred type.
//   2. Import the schema here.
//   3. Add it to `bridgeEventSchema`'s discriminated union.
//   4. Re-export the inferred type for downstream consumers.
//
// Rule: every schema's root MUST be `z.object({ type: z.literal("..."), ...})`
// so the top-level `discriminatedUnion("type")` works. If an event needs an
// inner sub-discriminator (see task-lifecycle.ts), nest it under `payload`.

import { z } from "zod";

import { approvalResolvedExternalSchema } from "./approval-resolved-external";
import { fileUploadedSchema } from "./file-uploaded";
import { messageIngestedSchema } from "./message-ingested";
import { sandboxStateChangedSchema } from "./sandbox-state-changed";
import { taskLifecycleSchema } from "./task-lifecycle";

export const bridgeEventSchema = z.discriminatedUnion("type", [
  messageIngestedSchema,
  approvalResolvedExternalSchema,
  taskLifecycleSchema,
  fileUploadedSchema,
  sandboxStateChangedSchema,
]);

export type BridgeEvent = z.infer<typeof bridgeEventSchema>;

// Union of the string discriminators — handy for exhaustive switch checks.
export type BridgeEventType = BridgeEvent["type"];

// Per-event schema + type re-exports. Downstream code that only cares about
// one event (e.g. a dedicated HTTP handler per type) can import narrowly.
export {
  approvalResolvedExternalSchema,
  fileUploadedSchema,
  messageIngestedSchema,
  sandboxStateChangedSchema,
  taskLifecycleSchema,
};

export type {
  ApprovalResolvedExternalEvent,
  ExternalDecision,
  ResolvedVia,
} from "./approval-resolved-external";
export type { FileUploadedEvent } from "./file-uploaded";
export type {
  MessageChannelValue,
  MessageIngestedEvent,
  MessageRoleValue,
} from "./message-ingested";
export type {
  SandboxState,
  SandboxStateChangedEvent,
} from "./sandbox-state-changed";
export type {
  TaskLifecycleEvent,
  TaskLifecyclePhase,
  TaskPriorityValue,
} from "./task-lifecycle";
