// Phase 08 Chunk 4: credential broker result shapes (DP-08-a).
//
// CRITICAL: raw provider tokens MUST NOT appear in any variant of
// `CredentialResult`. The broker returns either:
//   - a `scoped_client` handle (the concrete scoped client lives inside the
//     broker process; agent-core code only sees the opaque `clientId`), or
//   - a `token_lease` handle (a short-lived lease for which the underlying
//     bytes stay in the broker / OS keychain), or
//   - a `denied` envelope explaining why no credential was issued.
//
// Tool code that needs to *invoke* a provider asks the broker to perform the
// call on its behalf (via a separate runtime port, Phase 09) — it never reads
// the token directly.

import { z } from "zod";

const MetadataSchema = z
  .record(z.string().max(64), z.string().max(512))
  .refine((value) => Object.keys(value).length <= 16, {
    message: "metadata may contain at most 16 keys",
  });

const ScopedClientResultSchema = z
  .object({
    kind: z.literal("scoped_client"),
    clientId: z.string().min(1).max(256),
    expiresAt: z.number().int().positive(),
    metadata: MetadataSchema.optional(),
  })
  .strict();

const TokenLeaseResultSchema = z
  .object({
    kind: z.literal("token_lease"),
    leaseId: z.string().min(1).max(256),
    scope: z.string().min(1).max(256),
    expiresAt: z.number().int().positive(),
    metadata: MetadataSchema.optional(),
  })
  .strict();

const DeniedResultSchema = z
  .object({
    kind: z.literal("denied"),
    code: z.string().min(1).max(64),
    reason: z.string().max(1000),
  })
  .strict();

export const CredentialResultSchema = z.discriminatedUnion("kind", [
  ScopedClientResultSchema,
  TokenLeaseResultSchema,
  DeniedResultSchema,
]);

export type CredentialResult = z.infer<typeof CredentialResultSchema>;

export const CredentialBrokerErrorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("validation"),
      message: z.string().max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("not_found"),
      message: z.string().max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("expired"),
      message: z.string().max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("internal"),
      message: z.string().max(1000),
    })
    .strict(),
]);

export type CredentialBrokerError = z.infer<typeof CredentialBrokerErrorSchema>;
