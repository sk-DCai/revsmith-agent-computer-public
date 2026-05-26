// Phase 08 Chunk 3: ChosenModel — the validated, routing-selected model the
// `ModelInvokerPort` will dispatch to.
//
// Stays purely descriptive: `ChosenModel` carries enough metadata for the
// invoker to pick its concrete client and for downstream billing/metering to
// record the provider + model id. Capability flags mirror
// `getModelCapabilities` so the routing selector can verify required media
// kinds without re-deriving them at the invoker layer.

import { z } from "zod";

export const MODEL_PROVIDER_VALUES = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "moonshotai",
  "xiaomi",
] as const;

export const ModelProviderIdSchema = z.enum(MODEL_PROVIDER_VALUES);

export type ModelProviderId = z.infer<typeof ModelProviderIdSchema>;

const ModelCapabilitiesSchema = z
  .object({
    image: z.boolean(),
    file: z.boolean(),
    audio: z.boolean(),
  })
  .strict();

const NonNegNumber = z.number().min(0);

export const ChosenModelSchema = z
  .object({
    providerId: ModelProviderIdSchema,
    modelId: z.string().min(1).max(256),
    capabilities: ModelCapabilitiesSchema,
    supportsStreaming: z.boolean(),
    supportsToolCalls: z.boolean(),
    inputCostPerMTok: NonNegNumber.optional(),
    outputCostPerMTok: NonNegNumber.optional(),
  })
  .strict();

export type ChosenModel = z.infer<typeof ChosenModelSchema>;
