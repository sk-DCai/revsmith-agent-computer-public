// AgentRunEvent envelope = identity/sequencing/source metadata + discriminated
// { type, payload }.
//
// W1b-L5 (Package Boundary Review, WAVE-0 step 1): the envelope union
// (`AgentRunEventSchema` / `AgentRunEvent`), the source enum
// (`AgentRunEventSourceSchema` / `AgentRunEventSource`), and the type-tag union
// (`AgentRunEventType`) were re-homed DOWN into the zod-only
// `@revsmith/capability-protocol` leaf (`run-event.ts`) so agent-core's
// projection event-mappers consume them from the leaf instead of through the
// harness bare barrel. This module re-exports them so every harness-internal
// importer of `events/event-envelope.js` (and the harness barrel) keeps its
// existing path.
export {
  AgentRunEventSchema,
  AgentRunEventSourceSchema,
} from "@revsmith/capability-protocol";
export type {
  AgentRunEvent,
  AgentRunEventSource,
  AgentRunEventType,
} from "@revsmith/capability-protocol";
