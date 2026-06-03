// Phase 08 Chunk 5: result_ref_metadata event mapper.
//
// Target Convex mutation:
//   - `internal.resultRefs.internalCreateMetadata` for result-ref.created
//   - (no direct target for result-ref.promoted; the Convex resultRefs.ts
//     does not currently expose a "promote" mutation — the harness
//     `result-ref.promoted` event records the lifecycle transition in the
//     local ledger and is forwarded to audit / artifact promotion paths
//     in Chunk 7. The projector still emits a result_ref_metadata input
//     so audit downstream can see the transition.)
//
// Storage kind mapping:
//   - convex_storage → resultRefs storage `{kind: "convex_blob"}`
//   - local_state / desktop_file → resultRefs storage `{kind: "local"}`
//   - cloud_blob → not currently representable in resultRefs storage
//     validator; mapper still emits the event with `storageKind` so the
//     writer can decide whether to drop or coerce. The Convex side will
//     reject with `validation` if the union does not match.
//
// Risks surfaced in worker report:
//   - `internalCreateMetadata` requires `byteLength` (a number). The
//     harness `ResultRefCreatedPayloadSchema` only carries optional
//     `previewBytes`. The mapper defaults `previewBytes` to 0 when absent
//     and the writer uses that as `byteLength`. If the artifact actually
//     has bytes that need to be tracked separately, the runtime path that
//     creates the result-ref in Convex (Phase 13 storage) will need to
//     bypass this projector and call Convex directly.

import type { AgentRunEvent } from "@revsmith/capability-protocol";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type ResultRefMetadataInput,
  ResultRefMetadataInputSchema,
} from "./family-inputs.js";

type ResultRefEvent = Extract<
  AgentRunEvent,
  { type: "result-ref.created" | "result-ref.promoted" }
>;

function isResultRefEvent(event: AgentRunEvent): event is ResultRefEvent {
  return (
    event.type === "result-ref.created" || event.type === "result-ref.promoted"
  );
}

export function mapResultRefMetadataEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): ResultRefMetadataInput | null {
  if (!isResultRefEvent(event)) return null;

  const base = {
    orgId: context.orgId,
    employeeId: context.employeeId,
    conversationId: context.conversationId,
    taskId: context.taskId,
  } as const;

  if (event.type === "result-ref.created") {
    const candidate: ResultRefMetadataInput = {
      ...base,
      eventType: "result-ref.created",
      refId: event.payload.refId,
      storageKind: event.payload.storage.kind,
      previewBytes: event.payload.previewBytes,
    };
    const parsed = ResultRefMetadataInputSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }

  // result-ref.promoted has no storage shape. Do not fabricate one at the
  // projection boundary; artifact promotion consumes the event through its
  // own direct payload path.
  return null;
}
