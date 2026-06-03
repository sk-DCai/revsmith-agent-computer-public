import { z } from "zod";

export const HostRunDispatchSchema = z.object({
  agentRunId: z.string().min(1),
  orgId: z.string().min(1),
  leaseEpoch: z.number().int().positive(),
  holderId: z.string().min(1),
  resumeFromStepSeq: z.number().int().nonnegative(),
  reason: z.enum(["autonomous", "failover", "resume"]),
}).strict();

export type HostRunDispatchPayload = z.infer<typeof HostRunDispatchSchema>;

export const HostRunDispatchAckSchema = z.object({
  accepted: z.literal(true),
  hostRunRef: z.string().min(1),
}).strict();

export type HostRunDispatchAckPayload = z.infer<
  typeof HostRunDispatchAckSchema
>;

export function parseHostRunDispatch(value: unknown): HostRunDispatchPayload {
  return HostRunDispatchSchema.parse(value);
}

export function parseHostRunDispatchAck(
  value: unknown,
): HostRunDispatchAckPayload {
  return HostRunDispatchAckSchema.parse(value);
}
