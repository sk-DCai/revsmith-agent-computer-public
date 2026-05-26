// Phase 08 Chunk 4: credential type enumeration (DP-08-a).
//
// The four variants reflect the four storage/issuance shapes agent-core needs
// to ask for. The actual provider tokens are NEVER produced here — agent-core
// only describes *what kind of credential* a tool needs; the broker returns
// either a scoped client handle or a short-lived lease (see
// `credential-result.ts`).
//
// - oauth_app_connection: a Composio-style hosted OAuth app connection,
//   resolved by the cloud broker against `appConnections` (Phase 09).
// - api_key_provider:     an API-key-style provider credential, also resolved
//   by the cloud broker (Phase 09).
// - os_keychain_secret:   a secret stored in the desktop OS keychain (Phase 14
//   implements the keychain port).
// - env_var:              a process-env-backed secret, only allowed in trusted
//   workers (cloud broker, Phase 09).

import { z } from "zod";

export const CredentialTypeSchema = z.enum([
  "oauth_app_connection",
  "api_key_provider",
  "os_keychain_secret",
  "env_var",
]);

export type CredentialType = z.infer<typeof CredentialTypeSchema>;
