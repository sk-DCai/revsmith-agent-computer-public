import { z } from "zod";
import { AgentRunIdSchema } from "./projection-family.js";

export const SERVER_RUN_STREAM_PART_TOPIC = "part" as const;

export function serverRunStreamChannelName(agentRunId: string): `server-run:${string}` {
  return `server-run:${agentRunId}`;
}

export const ServerRunStreamSubscriptionTokenSchema = z.object({
  agentRunId: AgentRunIdSchema,
  channel: z.string().min(1),
  topics: z.tuple([z.literal(SERVER_RUN_STREAM_PART_TOPIC)]),
  key: z.string().min(1),
  apiBaseUrl: z.string().min(1).optional(),
});

export type ServerRunStreamSubscriptionToken = z.infer<
  typeof ServerRunStreamSubscriptionTokenSchema
>;
