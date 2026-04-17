// `file.uploaded` — the bridge's worker finished uploading a file produced
// inside an E2B sandbox.
//
// Ported shape from:
//   old repo: `src/lib/engine/file-persistence.ts`
//             (artifactMetadataSchema, persistArtifactFiles,
//              syncWorkspaceFiles)
//   new repo: `apps/web/convex/files.ts` (`internalCreateFromWorker` args)
//
// In the old repo file creation happened inline at task completion via
// `persistArtifactFiles`. In the new world the bridge uploads the bytes to
// the configured storage bucket (Convex Storage or external S3-like) and
// then emits this event so Convex can record the metadata row and bump
// conversation file counters.

import { z } from "zod";

// Matches `artifactMetadataSchema` in old file-persistence.ts plus the parent
// pointers from `FilePersistenceContext`.
export const fileUploadedSchema = z.object({
  type: z.literal("file.uploaded"),
  // orgId is the tenant owner. Convex re-validates via the parent pointers
  // (taskId/conversationId/employeeId must belong to this org).
  orgId: z.string().min(1),
  // File identity + metadata.
  filename: z.string().min(1),
  contentType: z.string().min(1),
  // Bytes. Non-negative; 0 is legal (empty file).
  size: z.number().int().nonnegative(),
  // Storage coordinates. `storageBucket` is a logical name ("revsmith-files",
  // "revsmith-exports", ...); `storageKey` is the object path inside it.
  storageBucket: z.string().min(1),
  storageKey: z.string().min(1),
  // Parent pointers — at least one of taskId/conversationId/employeeId
  // SHOULD be present so the file is reachable in the UI, but Convex tolerates
  // a bare file record (e.g. an orphaned workspace sync).
  // TODO: decide whether to enforce "at least one parent" at the Zod layer
  // or let Convex handle the policy. Leaving permissive here to match the
  // old `FileRepository.create` which accepted null parents.
  taskId: z.string().optional(),
  conversationId: z.string().optional(),
  employeeId: z.string().optional(),
  // Free-form bridge context (source path in the sandbox, hash, etc.).
  // TODO: old repo didn't persist this; decide whether to extend the Convex
  // schema to accept a `metadata` column on files before we wire this through.
  metadata: z.record(z.string(), z.unknown()).optional(),
  // ISO-8601 timestamp from the worker's upload completion. Audit-only;
  // Convex row ordering uses `_creationTime`.
  uploadedAt: z.string().datetime().optional(),
});

export type FileUploadedEvent = z.infer<typeof fileUploadedSchema>;
