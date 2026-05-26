// Phase 08 Chunk 4: typed credential request shape (DP-08-a).
//
// A `CredentialRequest` describes the *intent* to obtain a credential of a
// given type for a specific run/tool scope. `requestId` is the idempotency
// key — callers MUST reuse the same `requestId` across retries within a run so
// the broker can dedupe and return a cached envelope rather than minting a new
// scoped client / lease.
//
// `metadata` is bounded to keep cloud-broker payloads small and to prevent
// accidental leakage of provider tokens via free-form fields.

import { z } from "zod";
import { CredentialTypeSchema } from "./credential-type.js";

const ScopeSchema = z
  .object({
    orgId: z.string().min(1).max(128),
    employeeId: z.string().min(1).max(128),
    runId: z.string().min(1).max(128),
    toolName: z.string().max(128).optional(),
    resource: z.string().max(256).optional(),
  })
  .strict();

const MetadataSchema = z
  .record(z.string().max(64), z.string().max(512))
  .refine((value) => Object.keys(value).length <= 16, {
    message: "metadata may contain at most 16 keys",
  });

export const CredentialRequestSchema = z
  .object({
    type: CredentialTypeSchema,
    requestId: z.string().min(1).max(256),
    scope: ScopeSchema,
    metadata: MetadataSchema.optional(),
  })
  .strict();

export type CredentialRequest = z.infer<typeof CredentialRequestSchema>;
