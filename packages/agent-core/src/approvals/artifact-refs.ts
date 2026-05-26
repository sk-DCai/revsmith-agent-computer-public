// Phase 13 (Chunk 6 / DP-13-f): approval refs for artifact lifecycle
// operations.
//
// Phase 06 declared `CapabilityApprovalRefSchema` for tool-side actions
// (`fs.write`, `fs.edit`, `shell.exec`, …). Phase 13 adds the artifact-
// side counterpart: every promote / export / share / edit operation
// goes through the same approval engine in Phase 09 — agent-core just
// declares the closed string set so the engine has a typed surface to
// route on.
//
// The schema is intentionally separate from `CapabilityApprovalRefSchema`
// (we do NOT widen the capabilities union) — capabilities own
// tool-execution refs, agent-core owns artifact lifecycle refs.

import { z } from "zod";

export const ArtifactApprovalRefSchema = z.enum([
  "artifact.promote",
  "artifact.export",
  "artifact.share",
  "artifact.edit",
]);

export type ArtifactApprovalRef = z.infer<typeof ArtifactApprovalRefSchema>;

// Derived from the schema so adding a value to the enum cannot drift
// from the exported list. `z.enum` exposes the option set on `.options`.
export const ARTIFACT_APPROVAL_REFS: readonly ArtifactApprovalRef[] =
  ArtifactApprovalRefSchema.options;
