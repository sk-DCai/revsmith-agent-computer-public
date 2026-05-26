import { z } from "zod";
import {
  MemoryCategorySchema,
  MemoryModalitySchema,
  MemoryTypeSchema,
} from "../memory-store-port.js";

const baseProvenance = {
  entity: z.string().nullable(),
  modality: MemoryModalitySchema,
  confidence: z.number().min(0).max(1),
} as const;

const consolidationDraftShape = {
  orgId: z.string().min(1),
  employeeId: z.string().min(1),
  type: MemoryTypeSchema,
  category: MemoryCategorySchema,
  content: z.string().min(1),
  source: z.string().nullable(),
  isActive: z.literal(true),
  pinnedByUser: z.literal(false),
  pinnedAt: z.literal(null),
  sourceConversationId: z.string().min(1),
  writtenBy: z.literal("agent"),
  ...baseProvenance,
} as const;

const ConsolidationDraftSchema = z.object(consolidationDraftShape);

export const ConsolidationOpSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("write"),
    draft: ConsolidationDraftSchema,
  }),
  z.object({
    kind: z.literal("supersede"),
    existingId: z.string().min(1),
    replacementDraft: ConsolidationDraftSchema,
  }),
  z.object({
    kind: z.literal("confirm"),
    existingId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("noop"),
    reason: z.string().min(1),
  }),
]);

export const ConsolidationModelOutputSchema = z.object({
  operations: z.array(ConsolidationOpSchema).max(50),
});

export type ConsolidationOp = z.infer<typeof ConsolidationOpSchema>;
export type ConsolidationModelOutput = z.infer<
  typeof ConsolidationModelOutputSchema
>;
