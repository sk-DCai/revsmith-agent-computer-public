import { z } from "zod";

export const agentHostIpcChannels = {
  getStatus: "revsmith:agent-host:get-status",
} as const;

export const agentHostGetStatusRequestSchema = z.undefined();

const agentHostStatusBaseSchema = z.object({
  checkedAt: z.number().int().nonnegative(),
  host: z.literal("revsmith-agent-host"),
  protocolVersion: z.literal(1),
});

export const agentHostStatusSchema = z.discriminatedUnion("state", [
  agentHostStatusBaseSchema.extend({
    pid: z.number().int().positive(),
    ready: z.literal(true),
    startedAt: z.number().int().nonnegative(),
    state: z.literal("ready"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1).optional(),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("starting"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1).optional(),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("stopped"),
  }),
  agentHostStatusBaseSchema.extend({
    lastError: z.string().min(1),
    pid: z.number().int().positive().optional(),
    ready: z.literal(false),
    startedAt: z.number().int().nonnegative().optional(),
    state: z.literal("error"),
  }),
]);

export const agentHostGetStatusResponseSchema = agentHostStatusSchema;

export type AgentHostGetStatusRequest = z.infer<
  typeof agentHostGetStatusRequestSchema
>;
export type AgentHostStatus = z.infer<typeof agentHostStatusSchema>;

export function parseAgentHostGetStatusRequest(
  value: unknown,
): AgentHostGetStatusRequest {
  return agentHostGetStatusRequestSchema.parse(value);
}

export function parseAgentHostGetStatusResponse(
  value: unknown,
): AgentHostStatus {
  return agentHostGetStatusResponseSchema.parse(value);
}
