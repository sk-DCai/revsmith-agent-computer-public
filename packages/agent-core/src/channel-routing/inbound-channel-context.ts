// Phase 08 Chunk 9: inbound channel context.
//
// `InboundChannelContextSchema` captures the channel-side metadata of an
// inbound message that an agent run is responding to. The sticky-routing
// policy uses this context to mirror the inbound binding/sender on the
// outbound delivery so replies land back where the user spoke from.
//
// Per Section 10 R5 of PHASE_08_WORKING.md, the channel-type discriminator
// literal is mirrored verbatim from `packages/channels/src/types/*` rather
// than imported. agent-core's depcruise allowance is `agent-harness,
// capabilities, convex, shared` only — `@revsmith/channels` is NOT in that
// set. Channel-type alignment is enforced at runtime by Zod, not by
// structural typing.
//
// All ID fields use locally-declared bounded schemas (BoundedIdSchema,
// ShortStringSchema) to match the style of `family-inputs.ts`. Those schemas
// are intentionally not exported from `family-inputs.ts` (they are
// module-private), so we re-declare them here.

import { z } from "zod";

const BoundedIdSchema = z.string().min(1).max(128);
const ShortStringSchema = z.string().min(1).max(256);

export const ChannelTypeSchema = z.enum([
  "slack",
  "telegram",
  "whatsapp",
  "web",
  "desktop",
]);

export type ChannelType = z.infer<typeof ChannelTypeSchema>;

export const InboundChannelContextSchema = z
  .object({
    channelType: ChannelTypeSchema,
    channelBindingId: BoundedIdSchema,
    conversationId: BoundedIdSchema,
    originalMessageId: ShortStringSchema.optional(),
    senderId: BoundedIdSchema.optional(),
  })
  .strict();

export type InboundChannelContext = z.infer<typeof InboundChannelContextSchema>;
