// Phase 08 Chunk 3: model media capability table.
//
// Ports the prefix table from `apps/web/src/workflows/_lib/modelCapabilities.ts`
// verbatim. Keeps the model-routing selector honest about which models can
// ingest native AI SDK `image` / `file` / `audio` parts vs. which need a
// textual fallback (a reference to a mirrored `/workspace/inbox/...` path that
// the runtime file tools can read).
//
// Why a static table here instead of a registry: the existing registry
// resolves a single default model name — it does not enumerate models or
// describe capabilities. A small standalone table mapped by model-id prefix
// stays trivial to extend row-by-row.
//
// Naming convention follows the AI SDK / AI Gateway `provider/model` form
// already used by the legacy agent-turn executor
// (e.g. `anthropic/claude-haiku-4-5-20251001`).

export interface ModelCapabilities {
  readonly image: boolean;
  readonly file: boolean;
  readonly audio: boolean;
}

export type MimeKind = "image" | "file" | "audio" | "other";

const NONE: ModelCapabilities = { image: false, file: false, audio: false };
const IMAGE_ONLY: ModelCapabilities = {
  image: true,
  file: false,
  audio: false,
};
const IMAGE_FILE: ModelCapabilities = { image: true, file: true, audio: false };
const IMAGE_FILE_AUDIO: ModelCapabilities = {
  image: true,
  file: true,
  audio: true,
};

interface PrefixRule {
  readonly prefix: string;
  readonly caps: ModelCapabilities;
}

// Order matters: first matching prefix wins. Most-specific prefixes belong
// first. Vendor families that share a root capability profile collapse onto
// one row. This list mirrors apps/web verbatim.
const PREFIX_RULES: readonly PrefixRule[] = [
  { prefix: "anthropic/claude-", caps: IMAGE_FILE },
  { prefix: "google/gemini-", caps: IMAGE_FILE_AUDIO },
  { prefix: "openai/gpt-5.5", caps: IMAGE_FILE },
  { prefix: "openai/gpt-4o", caps: IMAGE_ONLY },
  { prefix: "openai/gpt-4.1", caps: IMAGE_ONLY },
  { prefix: "moonshotai/kimi-k2.6", caps: IMAGE_ONLY },
  { prefix: "xiaomi/mimo-v2.5-pro", caps: NONE },
];

export function getModelCapabilities(modelId: string): ModelCapabilities {
  const id = modelId.trim().toLowerCase();
  for (const rule of PREFIX_RULES) {
    if (id.startsWith(rule.prefix)) {
      return rule.caps;
    }
  }
  return NONE;
}

export function classifyMime(mime: string): MimeKind {
  const m = mime.trim().toLowerCase();
  if (m.startsWith("image/")) {
    return "image";
  }
  if (m.startsWith("audio/")) {
    return "audio";
  }
  if (
    m === "application/pdf" ||
    m.startsWith("application/") ||
    m.startsWith("text/")
  ) {
    return "file";
  }
  return "other";
}

/**
 * True if the model can ingest a part of this MIME natively. False means the
 * caller should emit a metadata-only text reference for the attachment.
 */
export function attachmentSupportedNatively(
  mime: string,
  caps: ModelCapabilities,
): boolean {
  const kind = classifyMime(mime);
  switch (kind) {
    case "image":
      return caps.image;
    case "file":
      return caps.file;
    case "audio":
      return caps.audio;
    case "other":
      return false;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
