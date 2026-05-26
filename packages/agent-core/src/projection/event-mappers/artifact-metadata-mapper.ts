// Phase 08 Chunk 5: artifact_metadata event mapper.
//
// Target Convex mutations:
//   - `internal.artifacts.internalCreatePreview` for artifact.created
//   - `internal.artifacts.internalUpdateStreaming` for artifact.updated
//   - `internal.artifacts.internalComplete` for artifact.completed
//
// Status transitions match `artifact-lifecycle-contract.md`:
//   - artifact.created   → status="draft" (writer will use create mutation)
//   - artifact.updated   → status="streaming"
//   - artifact.completed → status="complete"
//
// Risks surfaced in worker report:
//   - `internalCreatePreview` accepts optional `mediaType`, `entryFileId`,
//     `entryPath`, `contentRef`, `inlineContent`, `files`. None of these
//     are carried by the harness `ArtifactCreatedPayloadSchema` (which only
//     has `artifactId`, `kind`, optional `preview`). The mapper fills only
//     what it can; the Convex side defers content materialization to the
//     promotion path (Chunk 7) or a later phase.
//   - `internalComplete` REQUIRES a completion pointer (storage / inline /
//     contentRef / entryFile). The harness `artifact.completed` payload
//     carries only `artifactId`. The mapper returns the input anyway and
//     lets Convex throw `MISSING_ARTIFACT_CONTENT` if the artifact row
//     never received pointer fields via another path — the projector
//     classifies that as a `validation` error and does not retry.

import type { AgentRunEvent } from "@revsmith/agent-harness";
import type { ProjectionContext } from "../projection-writer-port.js";
import {
  type ArtifactMetadataInput,
  ArtifactMetadataInputSchema,
} from "./family-inputs.js";

type ArtifactEvent = Extract<
  AgentRunEvent,
  {
    type:
      | "artifact.created"
      | "artifact.updated"
      | "artifact.completed";
  }
>;

function isArtifactEvent(event: AgentRunEvent): event is ArtifactEvent {
  return (
    event.type === "artifact.created" ||
    event.type === "artifact.updated" ||
    event.type === "artifact.completed"
  );
}

export function mapArtifactMetadataEvent(
  event: AgentRunEvent,
  context: ProjectionContext,
): ArtifactMetadataInput | null {
  if (!isArtifactEvent(event)) return null;

  const base = {
    orgId: context.orgId,
    employeeId: context.employeeId,
    conversationId: context.conversationId,
  } as const;

  let candidate: ArtifactMetadataInput;
  switch (event.type) {
    case "artifact.created":
      candidate = {
        ...base,
        eventType: "artifact.created",
        artifactId: event.payload.artifactId,
        status: "draft",
        kind: event.payload.kind,
        summary: event.payload.preview,
      };
      break;
    case "artifact.updated":
      candidate = {
        ...base,
        eventType: "artifact.updated",
        artifactId: event.payload.artifactId,
        status: "streaming",
        // `kind` is not carried on update events; default to "unknown" so
        // the Input shape stays well-typed. The Convex update mutation
        // ignores `kind` if absent.
        kind: "unknown",
        revision: event.payload.revision,
      };
      break;
    case "artifact.completed":
      candidate = {
        ...base,
        eventType: "artifact.completed",
        artifactId: event.payload.artifactId,
        status: "complete",
        kind: "unknown",
      };
      break;
  }

  const parsed = ArtifactMetadataInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
