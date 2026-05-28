// Agent-host control-plane IPC schemas.
//
// These are pushed by the desktop main-process supervisor to the agent-host
// child (and corresponding responses returned). They are not part of the
// streaming agent-run path; they govern lifecycle and grant forwarding.
//
// Channels:
//   - `agentHost.updateGrants`        — push the active workspace grant set
//                                        (DP-14-h).
//   - `agentHost.shutdown`            — graceful stop request.
//   - `agentHost.checkpointSnapshot`  — force a replay snapshot for an
//                                        in-flight run.

import { z } from "zod";
import { workspaceGrantSchema } from "./agent-host-ipc.js";

const ipcErrorSchema = z.object({
  kind: z.string().min(1).max(64),
  message: z.string().max(2000),
});

// agentHost.updateGrants ----------------------------------------------------

export const agentHostUpdateGrantsRequestSchema = z.object({
  // PR-28 review MED-2 (sec): cap grants array; the matching cap on
  // startRun was missed during Chunk 1.
  grants: z.array(workspaceGrantSchema).max(64),
});

export type AgentHostUpdateGrantsRequest = z.infer<
  typeof agentHostUpdateGrantsRequestSchema
>;

export const agentHostUpdateGrantsResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostUpdateGrantsResponse = z.infer<
  typeof agentHostUpdateGrantsResponseSchema
>;

export function parseAgentHostUpdateGrantsRequest(
  value: unknown,
): AgentHostUpdateGrantsRequest {
  return agentHostUpdateGrantsRequestSchema.parse(value);
}

export function parseAgentHostUpdateGrantsResponse(
  value: unknown,
): AgentHostUpdateGrantsResponse {
  return agentHostUpdateGrantsResponseSchema.parse(value);
}

// agentHost.shutdown --------------------------------------------------------

export const agentHostShutdownRequestSchema = z.object({
  timeoutMs: z.number().int().positive().max(60_000).optional(),
});

export type AgentHostShutdownRequest = z.infer<
  typeof agentHostShutdownRequestSchema
>;

export const agentHostShutdownResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostShutdownResponse = z.infer<
  typeof agentHostShutdownResponseSchema
>;

export function parseAgentHostShutdownRequest(
  value: unknown,
): AgentHostShutdownRequest {
  return agentHostShutdownRequestSchema.parse(value);
}

export function parseAgentHostShutdownResponse(
  value: unknown,
): AgentHostShutdownResponse {
  return agentHostShutdownResponseSchema.parse(value);
}

// agentHost.checkpointSnapshot ----------------------------------------------

export const agentHostCheckpointSnapshotRequestSchema = z.object({
  agentRunId: z.string().min(1),
});

export type AgentHostCheckpointSnapshotRequest = z.infer<
  typeof agentHostCheckpointSnapshotRequestSchema
>;

export const agentHostCheckpointSnapshotResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      seq: z.number().int().nonnegative().optional(),
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostCheckpointSnapshotResponse = z.infer<
  typeof agentHostCheckpointSnapshotResponseSchema
>;

export function parseAgentHostCheckpointSnapshotRequest(
  value: unknown,
): AgentHostCheckpointSnapshotRequest {
  return agentHostCheckpointSnapshotRequestSchema.parse(value);
}

export function parseAgentHostCheckpointSnapshotResponse(
  value: unknown,
): AgentHostCheckpointSnapshotResponse {
  return agentHostCheckpointSnapshotResponseSchema.parse(value);
}

// agentHost.pushConvexConfig ------------------------------------------------

export const agentHostPushConvexConfigRequestSchema = z.object({
  // Both optional for partial updates (URL-only on first spawn before auth
  // completes; token-only after a silent refresh updates the access token).
  convexUrl: z.string().url().max(2048).optional(),
  authToken: z.string().max(8192).optional(),
});

export type AgentHostPushConvexConfigRequest = z.infer<
  typeof agentHostPushConvexConfigRequestSchema
>;

export const agentHostPushConvexConfigResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostPushConvexConfigResponse = z.infer<
  typeof agentHostPushConvexConfigResponseSchema
>;

export function parseAgentHostPushConvexConfigRequest(
  value: unknown,
): AgentHostPushConvexConfigRequest {
  return agentHostPushConvexConfigRequestSchema.parse(value);
}

export function parseAgentHostPushConvexConfigResponse(
  value: unknown,
): AgentHostPushConvexConfigResponse {
  return agentHostPushConvexConfigResponseSchema.parse(value);
}

// agentHost.pushApprovalKey -------------------------------------------------

export const agentHostPushApprovalKeyRequestSchema = z.object({
  // Hex-encoded 32-byte HMAC-SHA256 key (exactly 64 lowercase hex chars).
  // Never logged; the agent-host decodes to Buffer immediately and discards.
  keyHex: z.string().length(64).regex(/^[0-9a-f]+$/),
});

export type AgentHostPushApprovalKeyRequest = z.infer<
  typeof agentHostPushApprovalKeyRequestSchema
>;

export const agentHostPushApprovalKeyResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: ipcErrorSchema }),
]);

export type AgentHostPushApprovalKeyResponse = z.infer<
  typeof agentHostPushApprovalKeyResponseSchema
>;

export function parseAgentHostPushApprovalKeyRequest(
  value: unknown,
): AgentHostPushApprovalKeyRequest {
  return agentHostPushApprovalKeyRequestSchema.parse(value);
}

export function parseAgentHostPushApprovalKeyResponse(
  value: unknown,
): AgentHostPushApprovalKeyResponse {
  return agentHostPushApprovalKeyResponseSchema.parse(value);
}
