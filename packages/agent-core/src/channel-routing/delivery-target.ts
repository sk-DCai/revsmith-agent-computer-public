// Phase 08 Chunk 9: delivery target shape.
//
// `DeliveryTargetSchema` is the policy-output side of channel routing: it
// describes WHERE an outbound message should go. The shape is intentionally
// a strict subset of the per-adapter target shapes in
// `packages/channels/src/types/*` so a Phase 15 Chat-SDK adapter can
// translate one of these targets into a per-channel payload directly. We do
// not import from `@revsmith/channels` (see Section 10 R5).
//
// `format` is the output rendering hint:
//   - `text`     → plain text body (used by Telegram/WhatsApp/desktop CLI)
//   - `markdown` → markdown body (Slack mrkdwn / web chat / desktop)
//   - `card`     → structured approval-card payload (driven by approvalId
//                  + actionToken on the outbound draft)
//
// `recipientHints` are optional channel-specific routing hints (e.g. a list
// of @-mentions to ping or DM addresses to fan out to). Bounded to keep
// payloads display-safe and within Convex `outbox.enqueue` size limits.

import { z } from "zod";

const BoundedIdSchema = z.string().min(1).max(128);
const ShortStringSchema = z.string().min(1).max(256);
const RecipientHintSchema = z.string().min(1).max(256);

export const DeliveryFormatSchema = z.enum(["text", "markdown", "card"]);

export type DeliveryFormat = z.infer<typeof DeliveryFormatSchema>;

export const DeliveryTargetSchema = z
  .object({
    channelBindingId: BoundedIdSchema,
    senderId: BoundedIdSchema,
    format: DeliveryFormatSchema,
    recipientHints: z.array(RecipientHintSchema).max(8).optional(),
    replyToMessageId: ShortStringSchema.optional(),
  })
  .strict();

export type DeliveryTarget = z.infer<typeof DeliveryTargetSchema>;
