// Phase 08 Chunk 3: pure `selectModel` selector.
//
// Selects a `ChosenModel` for a given `ModelSelectionRequest`. No I/O, no
// provider calls — this is the input to the injected `ModelInvokerPort` which
// is responsible for the actual generate. Defaults per task kind are anchored
// on the current Anthropic Claude line because the `anthropic/claude-` prefix
// in the capability table supports image + file natively across the family.

import {
  getModelCapabilities,
  type ModelCapabilities,
} from "./model-capabilities.js";
import { ChosenModelSchema, type ChosenModel } from "./chosen-model.js";
import {
  MEDIA_KIND_VALUES,
  ModelSelectionRequestSchema,
  type MediaKind,
  type ModelSelectionRequest,
  type ModelTaskKind,
} from "./model-routing-request.js";

interface DefaultModelEntry {
  readonly providerId: ChosenModel["providerId"];
  readonly modelId: string;
}

// Task-kind defaults. Picked to match current Anthropic-family ids that the
// prefix table classifies as `IMAGE_FILE`. Consolidation gets the deepest
// reasoning slot (Opus); chat/plan get balanced quality (Sonnet); summary and
// tool_assist get the cheap/fast slot (Haiku).
const DEFAULTS_BY_TASK_KIND: Record<ModelTaskKind, DefaultModelEntry> = {
  consolidation: {
    providerId: "anthropic",
    modelId: "anthropic/claude-opus-4-7",
  },
  chat: {
    providerId: "anthropic",
    modelId: "anthropic/claude-sonnet-4-6",
  },
  plan: {
    providerId: "anthropic",
    modelId: "anthropic/claude-sonnet-4-6",
  },
  summary: {
    providerId: "anthropic",
    modelId: "anthropic/claude-haiku-4-5-20251001",
  },
  tool_assist: {
    providerId: "anthropic",
    modelId: "anthropic/claude-haiku-4-5-20251001",
  },
};

// Ordered fallback list. The selector walks it when a required media kind is
// not supported by the task-kind default. First entry whose capabilities cover
// all required kinds wins. Kept short on purpose — the registry override is
// the right escape hatch for non-Anthropic deployments.
const FALLBACK_MODELS: readonly DefaultModelEntry[] = [
  {
    providerId: "google",
    modelId: "google/gemini-2-5-pro",
  },
  {
    providerId: "anthropic",
    modelId: "anthropic/claude-sonnet-4-6",
  },
  {
    providerId: "anthropic",
    modelId: "anthropic/claude-haiku-4-5-20251001",
  },
];

function inferProviderFromModelId(
  modelId: string,
): ChosenModel["providerId"] | null {
  const id = modelId.trim().toLowerCase();
  if (id.startsWith("anthropic/")) {
    return "anthropic";
  }
  if (id.startsWith("openai/")) {
    return "openai";
  }
  if (id.startsWith("google/")) {
    return "google";
  }
  if (id.startsWith("openrouter/")) {
    return "openrouter";
  }
  if (id.startsWith("moonshotai/")) {
    return "moonshotai";
  }
  if (id.startsWith("xiaomi/")) {
    return "xiaomi";
  }
  return null;
}

function capabilitiesSatisfyRequired(
  caps: ModelCapabilities,
  required: readonly MediaKind[] | undefined,
): boolean {
  if (required === undefined || required.length === 0) {
    return true;
  }
  for (const kind of required) {
    if (kind === "image" && !caps.image) {
      return false;
    }
    if (kind === "file" && !caps.file) {
      return false;
    }
    if (kind === "audio" && !caps.audio) {
      return false;
    }
  }
  return true;
}

function buildChosenModelFromEntry(entry: DefaultModelEntry): ChosenModel {
  return ChosenModelSchema.parse({
    providerId: entry.providerId,
    modelId: entry.modelId,
    capabilities: getModelCapabilities(entry.modelId),
    supportsStreaming: true,
    supportsToolCalls: true,
  });
}

function buildChosenModelFromHint(modelId: string): ChosenModel {
  const providerId = inferProviderFromModelId(modelId);
  if (providerId === null) {
    throw new Error(
      `selectModel: hintedModelId "${modelId}" does not start with a known provider prefix; ` +
        `expected one of ${[
          "anthropic/",
          "openai/",
          "google/",
          "openrouter/",
          "moonshotai/",
          "xiaomi/",
        ].join(", ")}`,
    );
  }
  return ChosenModelSchema.parse({
    providerId,
    modelId,
    capabilities: getModelCapabilities(modelId),
    // Conservative defaults: Anthropic/OpenAI/Google all support streaming and
    // tool calls in their current generation. Concrete invokers may override.
    supportsStreaming: true,
    supportsToolCalls: true,
  });
}

function findInRegistry(
  registry: readonly ChosenModel[] | undefined,
  modelId: string,
): ChosenModel | null {
  if (registry === undefined || registry.length === 0) {
    return null;
  }
  const target = modelId.trim().toLowerCase();
  for (const entry of registry) {
    if (entry.modelId.trim().toLowerCase() === target) {
      return entry;
    }
  }
  return null;
}

function pickFallback(
  required: readonly MediaKind[] | undefined,
  registry: readonly ChosenModel[] | undefined,
): ChosenModel {
  // 1. Try the caller-supplied registry first.
  if (registry !== undefined) {
    for (const entry of registry) {
      if (capabilitiesSatisfyRequired(entry.capabilities, required)) {
        return entry;
      }
    }
  }
  // 2. Walk the built-in fallback list.
  for (const entry of FALLBACK_MODELS) {
    const caps = getModelCapabilities(entry.modelId);
    if (capabilitiesSatisfyRequired(caps, required)) {
      return buildChosenModelFromEntry(entry);
    }
  }
  // 3. Programmer error — no model in registry or built-in list satisfies the
  // required media kinds.
  const requested = (required ?? []).join(",");
  throw new Error(
    `selectModel: no available model satisfies required media kinds [${requested}]`,
  );
}

/**
 * Pure model selector. Given a validated `ModelSelectionRequest`, returns a
 * `ChosenModel`. Never performs I/O. Optional `registry` lets callers inject
 * an org/employee model catalog (Phase 09 will pipe this through).
 *
 * Errors (programmer-level, throw):
 * - hintedModelId is present but unknown prefix.
 * - hintedModelId cannot satisfy `requiredMediaKinds`.
 * - no built-in fallback satisfies `requiredMediaKinds` (and registry is empty
 *   or also cannot satisfy).
 */
export function selectModel(
  request: ModelSelectionRequest,
  registry?: readonly ChosenModel[],
): ChosenModel {
  const validated = ModelSelectionRequestSchema.parse(request);
  const required = validated.requiredMediaKinds;

  if (validated.hintedModelId !== undefined) {
    const fromRegistry = findInRegistry(registry, validated.hintedModelId);
    const hinted =
      fromRegistry ?? buildChosenModelFromHint(validated.hintedModelId);
    if (!capabilitiesSatisfyRequired(hinted.capabilities, required)) {
      throw new Error(
        `selectModel: hintedModelId "${validated.hintedModelId}" lacks required media capabilities ` +
          `[${(required ?? []).join(",")}]; available capabilities=${JSON.stringify(
            hinted.capabilities,
          )}`,
      );
    }
    return hinted;
  }

  const defaultEntry = DEFAULTS_BY_TASK_KIND[validated.taskKind];
  const defaultCaps = getModelCapabilities(defaultEntry.modelId);
  if (capabilitiesSatisfyRequired(defaultCaps, required)) {
    return buildChosenModelFromEntry(defaultEntry);
  }

  return pickFallback(required, registry);
}

export { MEDIA_KIND_VALUES };
