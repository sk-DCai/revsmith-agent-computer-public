import { z } from "zod";

export const InngestEventName = {
  AGENT_RUN_REQUESTED: "agent-run/autonomous.requested",
  AGENT_RUN_ORPHANED: "agent-run/orphaned.detected",
  AGENT_RUN_COMPLETED: "agent-run/completed",
  AGENT_RUN_FAILED: "agent-run/failed",
  AGENT_RUN_RESUME_REQUESTED: "agent-run/resume.requested",
  SCHEDULE_FIRE_REQUESTED: "schedule/fire.requested",
  SCHEDULE_DUE_SWEEP_REQUESTED: "schedule/due-sweep.requested",
  OUTBOX_DELIVERY_REQUESTED: "outbox/delivery.requested",
} as const;

export const AgentRunDispatchEventDataSchema = z.object({
  workflowRunId: z.string().min(1),
  orgId: z.string().min(1),
  deadLeaseEpoch: z.number().optional(),
});
export type AgentRunDispatchEventData = z.infer<
  typeof AgentRunDispatchEventDataSchema
>;

export const AgentRunResumeEventDataSchema = z.object({
  workflowRunId: z.string().min(1),
  orgId: z.string().min(1),
  hookToken: z.string().min(1),
  kind: z.enum(["approval", "user_input", "external"]),
  payload: z.unknown(),
});
export type AgentRunResumeEventData = z.infer<
  typeof AgentRunResumeEventDataSchema
>;

export const ScheduleFireEventDataSchema = z.object({
  scheduleId: z.string().min(1),
  firingAt: z.number(),
  orgId: z.string().min(1).optional(),
});
export type ScheduleFireEventData = z.infer<
  typeof ScheduleFireEventDataSchema
>;

export const ScheduleDueSweepEventDataSchema = z.object({
  now: z.number().optional(),
  limit: z.number().int().positive().optional(),
});
export type ScheduleDueSweepEventData = z.infer<
  typeof ScheduleDueSweepEventDataSchema
>;

export const OutboxDeliveryEventDataSchema = z.object({
  outboxEntryId: z.string().min(1),
  orgId: z.string().min(1),
});
export type OutboxDeliveryEventData = z.infer<
  typeof OutboxDeliveryEventDataSchema
>;

export function agentRunDispatchEventId(workflowRunId: string): string {
  return `agent-run:${workflowRunId}`;
}

export function agentRunResumeEventId(args: {
  workflowRunId: string;
  hookToken: string;
}): string {
  return `agent-run-resume:${args.workflowRunId}:${args.hookToken}`;
}

export function scheduleFireEventId(args: {
  scheduleId: string;
  firingAt: number;
}): string {
  return `fire:${args.scheduleId}:${args.firingAt}`;
}

export function outboxDeliveryEventId(outboxEntryId: string): string {
  return `outbox:${outboxEntryId}`;
}
