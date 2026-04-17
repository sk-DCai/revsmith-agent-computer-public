// `message.ingested` — bridge posts an inbound channel message to Convex.
//
// Ported shape from:
//   old repo: `src/app/api/messages/telegram/route.ts` (telegramIngressInputSchema)
//   old repo: `src/lib/engine/channel-message-service.ts` (IngestChannelMessageInput)
//
// In the new stack the bridge (apps/bridge) owns channel gateways and posts this
// event to a Convex HTTP action, which calls `internal.messages.internalCreateFromChannel`
// after resolving the conversation via counterpart lookup.

import { z } from "zod";

// Mirrors `MessageChannel` in old repo src/types/conversation.ts. Narrowed to
// inbound bridge channels (`dashboard` is out of scope — dashboard messages
// hit Convex directly via `api.messages.create`).
export const messageChannelSchema = z.union([
  z.literal("telegram"),
  z.literal("whatsapp"),
  z.literal("slack"),
  z.literal("matrix"),
  z.literal("email"),
  z.literal("sms"),
  // TODO: confirm final channel taxonomy once bridge gateways land
  // (migration_plan.md §7.6). Email/SMS are speculative here.
]);

// Old repo used 'user' | 'employee' | 'system'. Bridge ingress is always
// from an external counterpart, so `user` is the common case; `system` is
// reserved for gateway status pings that should land in-channel.
export const messageRoleSchema = z.union([
  z.literal("user"),
  z.literal("employee"),
  z.literal("system"),
]);

export const messageIngestedSchema = z.object({
  type: z.literal("message.ingested"),
  // Set by the bridge after resolving the orgId from its own employee-pool
  // metadata. Convex re-derives orgId from the conversation for defense-in-depth.
  orgId: z.string().min(1),
  employeeId: z.string().min(1),
  channel: messageChannelSchema,
  // Opaque external identity (telegram chat id, slack user id, phone number).
  counterpartId: z.string().min(1),
  counterpartName: z.string().min(1).optional(),
  // Used for idempotency — the bridge may retry; Convex dedupes on this.
  externalMessageId: z.string().min(1).optional(),
  role: messageRoleSchema,
  content: z.string().min(1),
  // TODO: attachments today are string IDs in the old repo; confirm whether
  // the bridge will preupload to Convex storage and pass storage keys, or
  // pass URLs for the worker to fetch. Schema accepts either for now.
  attachments: z.array(z.string()).optional(),
  // Free-form bridge metadata (gateway headers, routing hints, etc.).
  metadata: z.record(z.string(), z.unknown()).optional(),
  // ISO-8601 UTC timestamp from the channel provider. Used for audit, not
  // ordering (Convex `_creationTime` is the source of truth for ordering).
  receivedAt: z.string().datetime().optional(),
});

export type MessageIngestedEvent = z.infer<typeof messageIngestedSchema>;
export type MessageChannelValue = z.infer<typeof messageChannelSchema>;
export type MessageRoleValue = z.infer<typeof messageRoleSchema>;
