// Phase 09: ship env-var-backed cloud broker; wire Convex appConnections
//
// Phase 08 Chunk 4: `CredentialBrokerPort` typed interface (DP-08-a).
//
// Tools call `requestCredential(req)` and receive either a scoped client
// handle or a short-lived token lease (see `credential-result.ts`). Raw
// provider tokens never cross this port. Concrete implementations:
//   - cloud broker (env/Convex appConnections)  → Phase 09
//   - desktop broker (OS keychain via Electron) → Phase 14
//   - in-memory test broker                     → this chunk
//
// Reuses the existing `Result<T, E>` shape exported from
// `../memory/write/result.js` — no `neverthrow` runtime dep is added.

import type { Result } from "../memory/write/result.js";
import type { CredentialRequest } from "./credential-request.js";
import type {
  CredentialBrokerError,
  CredentialResult,
} from "./credential-result.js";

export interface CredentialBrokerPort {
  requestCredential(
    req: CredentialRequest,
  ): Promise<Result<CredentialResult, CredentialBrokerError>>;
  releaseLease(
    leaseId: string,
  ): Promise<Result<void, CredentialBrokerError>>;
}
