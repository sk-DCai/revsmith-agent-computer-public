// Phase 09: replace with Convex-backed broker that resolves appConnections and policies
//
// Phase 08 Chunk 4: in-memory test impl of `CredentialBrokerPort` (DP-08-a).
//
// This broker is for unit/integration tests only. It does NOT store any
// provider secrets — the name "in-memory" refers to the request/lease registry
// the broker maintains in process memory. Behavior:
//   - Validates each `CredentialRequest` via `CredentialRequestSchema.parse`.
//   - Idempotent on `requestId`: the same `requestId` returns the exact same
//     `CredentialResult` envelope for the lifetime of the broker.
//   - Optional `allowList` restricts which `CredentialType`s are issued; types
//     outside the allow-list resolve to `{kind: "denied", ...}`.
//   - `oauth_app_connection` / `api_key_provider` synthesize a `scoped_client`
//     handle; `os_keychain_secret` / `env_var` synthesize a `token_lease`
//     handle.
//   - `expiresAt` = `clock() + (ttlMs ?? 5 * 60 * 1000)`.
//   - `releaseLease(leaseId)` returns `ok(undefined)` for any handle this
//     broker minted (scoped clients and leases alike), and `not_found`
//     otherwise.

import { err, ok, type Result } from "../memory/write/result.js";
import type { CredentialBrokerPort } from "./credential-broker-port.js";
import {
  CredentialRequestSchema,
  type CredentialRequest,
} from "./credential-request.js";
import type {
  CredentialBrokerError,
  CredentialResult,
} from "./credential-result.js";
import type { CredentialType } from "./credential-type.js";

const DEFAULT_TTL_MS = 5 * 60 * 1000;

export interface InMemoryCredentialBrokerOptions {
  readonly allowList?: ReadonlySet<CredentialType>;
  readonly clock?: () => number;
  readonly ttlMs?: number;
  readonly idFactory?: () => string;
}

const SCOPED_CLIENT_TYPES: ReadonlySet<CredentialType> = new Set<CredentialType>(
  ["oauth_app_connection", "api_key_provider"],
);

function defaultClock(): number {
  return Date.now();
}

function defaultIdFactory(): string {
  // `crypto.randomUUID` is available on Node 20+ globally and in the browser.
  return globalThis.crypto.randomUUID();
}

function buildResult(
  request: CredentialRequest,
  now: number,
  ttlMs: number,
  idFactory: () => string,
): CredentialResult {
  const expiresAt = now + ttlMs;
  if (SCOPED_CLIENT_TYPES.has(request.type)) {
    return {
      kind: "scoped_client",
      clientId: `in-memory-${idFactory()}`,
      expiresAt,
    };
  }
  return {
    kind: "token_lease",
    leaseId: `in-memory-${idFactory()}`,
    scope: `${request.scope.orgId}:${request.scope.employeeId}:${request.scope.runId}`,
    expiresAt,
  };
}

function describeValidationError(error: unknown): CredentialBrokerError {
  if (error instanceof Error) {
    return { kind: "validation", message: error.message };
  }
  return { kind: "validation", message: "invalid credential request" };
}

export function createInMemoryCredentialBroker(
  options: InMemoryCredentialBrokerOptions = {},
): CredentialBrokerPort {
  const clock = options.clock ?? defaultClock;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const idFactory = options.idFactory ?? defaultIdFactory;
  const allowList = options.allowList;

  // Request-id → cached envelope. The cache is keyed on `requestId` only;
  // re-using the same id with different scope is *not* a supported pattern
  // and the cached envelope wins (callers must mint a fresh `requestId` per
  // logical credential request).
  const cache = new Map<string, CredentialResult>();
  // Issued handle ids (scoped client ids + lease ids) the broker can release.
  const issuedHandles = new Set<string>();

  return {
    async requestCredential(
      raw: CredentialRequest,
    ): Promise<Result<CredentialResult, CredentialBrokerError>> {
      let parsed: CredentialRequest;
      try {
        parsed = CredentialRequestSchema.parse(raw);
      } catch (error: unknown) {
        return err(describeValidationError(error));
      }

      const cached = cache.get(parsed.requestId);
      if (cached !== undefined) {
        return ok(cached);
      }

      if (allowList !== undefined && !allowList.has(parsed.type)) {
        const denied: CredentialResult = {
          kind: "denied",
          code: "credential_type_not_allowed",
          reason: `credential type '${parsed.type}' is not in this broker's allow-list`,
        };
        cache.set(parsed.requestId, denied);
        return ok(denied);
      }

      const result = buildResult(parsed, clock(), ttlMs, idFactory);
      cache.set(parsed.requestId, result);
      if (result.kind === "scoped_client") {
        issuedHandles.add(result.clientId);
      } else if (result.kind === "token_lease") {
        issuedHandles.add(result.leaseId);
      }
      return ok(result);
    },

    async releaseLease(
      leaseId: string,
    ): Promise<Result<void, CredentialBrokerError>> {
      if (!issuedHandles.has(leaseId)) {
        return err({
          kind: "not_found",
          message: `no active lease with id '${leaseId}'`,
        });
      }
      issuedHandles.delete(leaseId);
      return ok(undefined);
    },
  };
}
