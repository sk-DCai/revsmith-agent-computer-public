// Phase 14: implement in apps/desktop/electron/agent-host using OS keychain (macOS Keychain / Windows DPAPI / libsecret)
//
// Phase 08 Chunk 4: `OsKeychainPort` typed interface (DP-08-a).
//
// Agent-core never reads or writes OS keychain bytes itself — this interface
// exists so the cloud broker (Phase 09) and desktop broker (Phase 14) share a
// single shape, and so tests can substitute a fake. The `secret` parameter on
// `set` is the actual provider bytes that the OS keychain will store on the
// caller's behalf. **Callers MUST NOT log this value.** Errors surface as
// `CredentialBrokerError` so consumers can compose against a single error
// taxonomy across the broker port and the keychain port.

import type { Result } from "../memory/write/result.js";
import type { CredentialBrokerError } from "./credential-result.js";

export interface OsKeychainPort {
  /**
   * Returns the secret bytes for `key`, or `null` if the keychain does not
   * have an entry. The actual bytes MUST NOT be logged or echoed into events.
   */
  get(
    key: string,
  ): Promise<Result<string | null, CredentialBrokerError>>;
  /**
   * Stores `secret` under `key`. Implementations overwrite any existing entry.
   * `secret` is the provider's actual bytes — handle with care.
   */
  set(
    key: string,
    secret: string,
  ): Promise<Result<void, CredentialBrokerError>>;
  /**
   * Removes the entry for `key`. Implementations return `ok(undefined)` for
   * missing keys (delete is idempotent) and surface `not_found` only when the
   * underlying store reports a hard error.
   */
  delete(
    key: string,
  ): Promise<Result<void, CredentialBrokerError>>;
}
