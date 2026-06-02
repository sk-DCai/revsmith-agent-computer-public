// Phase 08 Chunk 3: ModelSelectionRequest — the validated input to the pure
// `selectModel` selector.
//
// Named `ModelSelectionRequest` (not `ModelRoutingRequest`) because the
// selector here works at a higher level (task kind + required media) and
// produces a `ChosenModel`. (The Phase 07 `ModelRoutingPort` consolidation
// adapter that once owned the `ModelRoutingRequest<T>` generic was removed
// with the memory-consolidation engine.)
//
// The `"consolidation"` task kind below is retained for completeness even
// though the consolidation engine has been deleted; the live evidence-curation
// path supersedes it. Removing the literal would touch the wired `selectModel`
// request schema + its exhaustive defaults table, so it is left as a harmless
// orphaned value for a future model-routing cleanup.

import { z } from "zod";

export const MODEL_TASK_KIND_VALUES = [
  "consolidation",
  "chat",
  "plan",
  "summary",
  "tool_assist",
] as const;

export const ModelTaskKindSchema = z.enum(MODEL_TASK_KIND_VALUES);

export type ModelTaskKind = z.infer<typeof ModelTaskKindSchema>;

export const MEDIA_KIND_VALUES = ["image", "file", "audio"] as const;

export const MediaKindSchema = z.enum(MEDIA_KIND_VALUES);

export type MediaKind = z.infer<typeof MediaKindSchema>;

const MetadataSchema = z
  .record(z.string().min(1).max(64), z.string().max(256))
  .refine((value) => Object.keys(value).length <= 16, {
    message: "metadata may have at most 16 entries",
  });

export const ModelSelectionRequestSchema = z
  .object({
    taskKind: ModelTaskKindSchema,
    requiredMediaKinds: z
      .array(MediaKindSchema)
      .max(MEDIA_KIND_VALUES.length)
      .readonly()
      .optional(),
    hintedModelId: z.string().min(1).max(256).optional(),
    maxOutputTokens: z.number().int().positive().max(200_000).optional(),
    metadata: MetadataSchema.optional(),
  })
  .strict();

export type ModelSelectionRequest = z.infer<typeof ModelSelectionRequestSchema>;
