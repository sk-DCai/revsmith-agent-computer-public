// Phase 08 Chunk 3: ModelSelectionRequest — the validated input to the pure
// `selectModel` selector.
//
// Renamed away from "ModelRoutingRequest" to avoid colliding with the
// pre-existing Phase 07 `ModelRoutingRequest<T>` generic exported from
// `packages/agent-core/src/memory/consolidate/model-routing-port.ts`, which is
// the schema-typed request passed to a `ModelRoutingPort.generateObject` call.
// The selector here works at a higher level (task kind + required media) and
// produces a `ChosenModel`; the Phase 07 type wraps a Zod schema + prompt for
// a specific consolidation call. Keeping the names distinct prevents
// accidental cross-wiring and lets both interfaces coexist in `index.ts`.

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
