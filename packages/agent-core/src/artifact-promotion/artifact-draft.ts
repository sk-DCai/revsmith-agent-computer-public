// Phase 08 Chunk 7: artifact-promotion draft schema.
//
// Mirrors the agent-facing Convex mutations
// `artifacts.create` / `internal.artifacts.internalCreatePreview` (see
// `packages/convex/convex/artifacts.ts`). The draft only carries the
// fields the artifact-promotion POLICY can derive from a result-ref or
// tool-output: identity (orgId, employeeId, conversationId, agentRunId,
// taskId), provenance (sourceToolName, toolCallId, resultRefId), the
// content shape (mimeType, sizeBytes, kind, summary/title), and a
// lifecycle status drawn from the locked `ArtifactStatusSchema`
// (`draft|streaming|complete|failed`).
//
// Status discriminator is REUSED from
// `projection/event-mappers/family-inputs.ts` per
// `artifact-lifecycle-contract.md` — we do not redefine the enum.
//
// Field names map to Convex mutation args:
//   - `title`         → `internalCreatePreview.title`
//   - `summary`       → `internalCreatePreview.summary` /
//                       `artifacts.create.summary`
//   - `mimeType`      → `internalCreatePreview.mediaType`
//   - `kind`          → `internalCreatePreview.kind` (≈ `artifacts.create.type`)
//   - `sourceTool`    → `internalCreatePreview.sourceTool` /
//                       `artifacts.create.sourceTool`
//   - `sizeBytes`     → `artifacts.create.size`
//   - `provenance.*`  → carried as projection metadata so Phase 14 can
//                       wire them into Convex `metadata` payloads.

import { z } from "zod";
import { ArtifactStatusSchema } from "../projection/event-mappers/family-inputs.js";

const BoundedIdSchema = z.string().min(1).max(128);
// `title` and `summary` are caller-supplied free-form strings derived
// from tool output. They are bounded here, but downstream display
// surfaces (Phase 11 UI / Phase 15 channel adapters) MUST escape them
// before HTML rendering — agent-core does not run an HTML scrubber.
const TitleSchema = z.string().min(1).max(256);
const SummarySchema = z.string().max(2000);
const ShortStringSchema = z.string().max(256);
const MimeTypeSchema = z.string().min(1).max(256);
const ToolNameSchema = z.string().min(1).max(128);

// Provenance ties the artifact back to the harness emission point. The
// harness `result-ref.promoted` payload carries `refId`; tool outputs
// carry `toolCallId`. Both are required to dedupe a second promote of
// the same logical resource — we always keep `resultRefId` so the
// idempotency key in the handler is stable.
export const ArtifactProvenanceSchema = z
  .object({
    agentRunId: BoundedIdSchema,
    resultRefId: BoundedIdSchema,
    toolCallId: BoundedIdSchema.optional(),
  })
  .strict();

export type ArtifactProvenance = z.infer<typeof ArtifactProvenanceSchema>;

export const ArtifactDraftSchema = z
  .object({
    orgId: BoundedIdSchema,
    employeeId: BoundedIdSchema,
    conversationId: BoundedIdSchema.optional(),
    taskId: BoundedIdSchema.optional(),
    title: TitleSchema,
    summary: SummarySchema.default(""),
    // `kind` mirrors Convex `internalCreatePreview.kind` and also feeds
    // `artifacts.create.type` (the Convex create mutation maps `kind`
    // through `buildType()` to `type`). Bounded short string so it stays
    // display-safe.
    kind: ShortStringSchema,
    mimeType: MimeTypeSchema,
    sizeBytes: z.number().int().nonnegative(),
    // Status defaults to "draft" per `artifact-lifecycle-contract.md`.
    // The handler never produces "streaming" or "complete" — those are
    // owned by the Convex update / complete mutations that fire later in
    // the lifecycle. The promotion path only ever emits "draft".
    status: ArtifactStatusSchema.default("draft"),
    sourceTool: ToolNameSchema,
    provenance: ArtifactProvenanceSchema,
  })
  .strict();

export type ArtifactDraft = z.infer<typeof ArtifactDraftSchema>;
