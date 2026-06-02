// W2 — tier-based model resolution for the shared turn loop.
//
// Before this helper the loop used a bare `modelId` passthrough (caller string,
// then employee `defaultModelId`, else error) with NO tier logic and NO
// media-capability check. This wires `selectModel` (Opus/Sonnet/Haiku per
// `taskKind` + image/file/audio capability checks) into that block while
// preserving the existing precedence:
//
//   1. A caller/employee-supplied id wins (it becomes `selectModel`'s
//      `hintedModelId`) — UNLESS it cannot satisfy the media kinds the turn's
//      attachments require, in which case we fall back to tier selection so the
//      turn does not hard-fail on a model/attachment mismatch.
//   2. With no hint, `selectModel` picks the task-kind default and walks the
//      media-capability fallback list.
//   3. The "no modelId + no employee default" error guard is preserved by the
//      caller (this helper is only invoked once a candidate id is known OR a
//      taskKind-only selection is explicitly requested).
//
// Pure: no I/O. `selectModel` is itself pure (capability table + fallback list).

import { classifyMime } from "../model-routing/model-capabilities.js";
import type {
  MediaKind,
  ModelTaskKind,
} from "../model-routing/model-routing-request.js";
import { selectModel } from "../model-routing/select-model.js";
import type { InboundAttachment } from "./attachment-parts.js";

export interface ResolveTurnModelInput {
  /**
   * Caller/employee-resolved model id, when present. Becomes the
   * `hintedModelId` (caller-wins) unless it fails the media-capability check.
   */
  readonly hintedModelId: string | undefined;
  /** Attachments resolved for this turn; their mime types drive media kinds. */
  readonly attachments: readonly InboundAttachment[];
  /** Task kind for tier defaults. Defaults to "chat" (a user turn). */
  readonly taskKind?: ModelTaskKind;
}

/**
 * Maps the turn's attachments to the distinct set of required media kinds the
 * model must natively ingest. An attachment whose mime is `other` (e.g. an
 * archive) is treated as a `file` so a file-capable model is still preferred.
 */
export function requiredMediaKindsFromAttachments(
  attachments: readonly InboundAttachment[],
): MediaKind[] {
  const kinds = new Set<MediaKind>();
  for (const att of attachments) {
    const kind = classifyMime(att.mimeType);
    if (kind === "image") kinds.add("image");
    else if (kind === "audio") kinds.add("audio");
    else kinds.add("file"); // "file" and "other" both want a file-capable model
  }
  return [...kinds];
}

/**
 * Resolves the concrete model id for the turn via `selectModel`. Returns the
 * `provider/model` id string the StreamWriter binds to.
 *
 * Caller-wins precedence: a present `hintedModelId` is honored unless it cannot
 * satisfy the required media kinds, in which case we drop the hint and let the
 * task-kind default + media fallback choose a capable model.
 */
export function resolveTurnModelId(input: ResolveTurnModelInput): string {
  const taskKind: ModelTaskKind = input.taskKind ?? "chat";
  const requiredMediaKinds = requiredMediaKindsFromAttachments(
    input.attachments,
  );

  // First attempt: honor the hint (caller-wins).
  if (input.hintedModelId !== undefined && input.hintedModelId.length > 0) {
    try {
      const chosen = selectModel({
        taskKind,
        hintedModelId: input.hintedModelId,
        ...(requiredMediaKinds.length > 0 ? { requiredMediaKinds } : {}),
      });
      return chosen.modelId;
    } catch {
      // The hinted model exists but cannot satisfy the required media kinds (or
      // its prefix is unknown). Fall through to tier selection so the turn runs
      // on a capable model rather than failing.
      const fallback = selectModel({
        taskKind,
        ...(requiredMediaKinds.length > 0 ? { requiredMediaKinds } : {}),
      });
      return fallback.modelId;
    }
  }

  // No hint: pure tier selection.
  const chosen = selectModel({
    taskKind,
    ...(requiredMediaKinds.length > 0 ? { requiredMediaKinds } : {}),
  });
  return chosen.modelId;
}
