// Agent-host stdout line schemas (DP-14-f).
//
// The agent-host child writes newline-delimited JSON to its stdout. Each line
// is one of:
//   - `{ kind: "response", id, ok, result?, error? }` (existing JSON-RPC
//     response shape used by `apps/desktop/electron/agent-host/index.ts`)
//   - `{ kind: "event", agentRunId, event }` (new — DurableAgent timeline
//     events streamed back to the renderer through the supervisor)
//
// Both consumers (the supervisor in `apps/desktop/electron/main.ts` and the
// renderer) revalidate the inner `event` payload against
// `TimelineEventSchema` from `@revsmith/agent-harness` at the renderer-bound
// seam; this module keeps the harness schema as `z.unknown()` to honor the
// `capability-protocol` allowed: [] direction rule.

import { z } from "zod";

const responseErrorSchema = z.object({
  message: z.string(),
  kind: z.string().optional(),
});

export const agentHostResponseLineSchema = z.object({
  kind: z.literal("response"),
  id: z.string().min(1),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: responseErrorSchema.optional(),
});

export type AgentHostResponseLine = z.infer<typeof agentHostResponseLineSchema>;

export const agentHostStreamEventLineSchema = z.object({
  kind: z.literal("event"),
  agentRunId: z.string().min(1),
  // The inner timeline event is validated by the consumer against
  // `TimelineEventSchema` from `@revsmith/agent-harness`.
  event: z.unknown(),
});

export type AgentHostStreamEventLine = z.infer<
  typeof agentHostStreamEventLineSchema
>;

export const agentHostLineSchema = z.discriminatedUnion("kind", [
  agentHostResponseLineSchema,
  agentHostStreamEventLineSchema,
]);

export type AgentHostLine = z.infer<typeof agentHostLineSchema>;

export function parseAgentHostLine(value: unknown): AgentHostLine {
  return agentHostLineSchema.parse(value);
}

export function parseAgentHostResponseLine(
  value: unknown,
): AgentHostResponseLine {
  return agentHostResponseLineSchema.parse(value);
}

export function parseAgentHostStreamEventLine(
  value: unknown,
): AgentHostStreamEventLine {
  return agentHostStreamEventLineSchema.parse(value);
}
