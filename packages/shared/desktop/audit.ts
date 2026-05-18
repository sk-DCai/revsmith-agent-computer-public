import { z } from "zod";
import { jsonValueSchema } from "./json";

export const desktopAuditActionValues = [
  "capability_node.registered",
  "capability_node.heartbeat",
  "capability_node.offline",
  "workspace_grant.created",
  "workspace_grant.revoked",
  "capability_request.created",
  "capability_request.claimed",
  "capability_request.completed",
  "capability_request.failed",
  "capability_request.expired",
  "local_file.registered",
  "local_file.read",
  "local_file.written",
  "preview.opened",
  "preview.closed",
] as const;

export const desktopAuditActionSchema = z.enum(desktopAuditActionValues);

export const desktopAuditEventSchema = z.object({
  eventId: z.string().min(1),
  orgId: z.string().min(1),
  action: desktopAuditActionSchema,
  source: z.literal("desktop"),
  nodeId: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  employeeId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  requestId: z.string().min(1).optional(),
  workspaceGrantId: z.string().min(1).optional(),
  fileId: z.string().min(1).optional(),
  reason: z.string().min(1).optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
  createdAt: z.number(),
});

export type DesktopAuditAction = z.infer<typeof desktopAuditActionSchema>;
export type DesktopAuditEvent = z.infer<typeof desktopAuditEventSchema>;

