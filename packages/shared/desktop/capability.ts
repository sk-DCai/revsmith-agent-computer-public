import { z } from "zod";
import { jsonValueSchema } from "./json";

export const capabilityKindValues = [
  "file_operations",
  "process_operations",
  "preview",
  "browser_harness",
  "skill_pack",
] as const;

export const capabilityNodeStatusValues = [
  "online",
  "offline",
  "disabled",
  "revoked",
] as const;

export const workspaceGrantStatusValues = [
  "active",
  "paused",
  "revoked",
  "expired",
] as const;

export const capabilityRequestStatusValues = [
  "pending",
  "in_flight",
  "completed",
  "failed",
  "dead",
  "expired",
  "cancelled",
] as const;

export const capabilityRequestExpiredReasonValues = [
  "unclaimed_timeout",
  "lease_timeout",
] as const;

export const capabilityKindSchema = z.enum(capabilityKindValues);
export const capabilityNodeStatusSchema = z.enum(capabilityNodeStatusValues);
export const workspaceGrantStatusSchema = z.enum(workspaceGrantStatusValues);
export const capabilityRequestStatusSchema = z.enum(capabilityRequestStatusValues);
export const capabilityRequestExpiredReasonSchema = z.enum(capabilityRequestExpiredReasonValues);

export type CapabilityKind = z.infer<typeof capabilityKindSchema>;
export type CapabilityNodeStatus = z.infer<typeof capabilityNodeStatusSchema>;
export type WorkspaceGrantStatus = z.infer<typeof workspaceGrantStatusSchema>;
export type CapabilityRequestStatus = z.infer<typeof capabilityRequestStatusSchema>;
export type CapabilityRequestExpiredReason = z.infer<typeof capabilityRequestExpiredReasonSchema>;

export const capabilityDescriptorSchema = z.object({
  kind: capabilityKindSchema,
  version: z.string().min(1),
  methods: z.array(z.string().min(1)),
  requiresHumanPresent: z.boolean().optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export type CapabilityDescriptor = z.infer<typeof capabilityDescriptorSchema>;

export const capabilityNodeSchema = z.object({
  nodeId: z.string().min(1),
  orgId: z.string().min(1),
  userId: z.string().min(1),
  deviceName: z.string().min(1),
  platform: z.union([
    z.literal("darwin"),
    z.literal("win32"),
    z.literal("linux"),
  ]),
  appVersion: z.string().min(1),
  bridgeVersion: z.string().min(1),
  status: capabilityNodeStatusSchema,
  capabilities: z.array(capabilityDescriptorSchema),
  lastSeenAt: z.number(),
  leaseExpiresAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type CapabilityNode = z.infer<typeof capabilityNodeSchema>;

// P2-E — V1 grant permissions: {read, write, shell} only. Legacy `delete`
// and `execute` toggles were removed: `local_file.delete` is gated by
// `write`; `local_shell.python_install` is gated by `shell`.
export const workspaceGrantPermissionsSchema = z.object({
  read: z.boolean(),
  write: z.boolean(),
  shell: z.boolean(),
});

export type WorkspaceGrantPermissions = z.infer<typeof workspaceGrantPermissionsSchema>;

export const workspaceGrantSchema = z.object({
  workspaceGrantId: z.string().min(1),
  orgId: z.string().min(1),
  nodeId: z.string().min(1),
  label: z.string().min(1),
  status: workspaceGrantStatusSchema,
  permissions: workspaceGrantPermissionsSchema,
  fileMapVersion: z.number(),
  createdByUserId: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  expiresAt: z.number().optional(),
  revokedAt: z.number().optional(),
});

export type WorkspaceGrant = z.infer<typeof workspaceGrantSchema>;

export const capabilityRequestErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  retryable: z.boolean(),
  details: z.record(z.string(), jsonValueSchema).optional(),
});

export type CapabilityRequestError = z.infer<typeof capabilityRequestErrorSchema>;

export const capabilityRequestSchema = z.object({
  requestId: z.string().min(1),
  orgId: z.string().min(1),
  conversationId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  nodeId: z.string().min(1).optional(),
  workspaceGrantId: z.string().min(1).optional(),
  capabilityKind: capabilityKindSchema,
  method: z.string().min(1),
  status: capabilityRequestStatusSchema,
  idempotencyKey: z.string().min(1),
  params: jsonValueSchema,
  result: jsonValueSchema.optional(),
  error: capabilityRequestErrorSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  claimAfter: z.number().optional(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  unclaimedExpiresAt: z.number(),
  claimedByNodeId: z.string().min(1).optional(),
  claimedAt: z.number().optional(),
  leaseToken: z.string().min(1).optional(),
  leaseExpiresAt: z.number().optional(),
  completedAt: z.number().optional(),
  expiredReason: capabilityRequestExpiredReasonSchema.optional(),
});

export type CapabilityRequest = z.infer<typeof capabilityRequestSchema>;
