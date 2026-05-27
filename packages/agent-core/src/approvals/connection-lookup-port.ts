// Phase 12 / Chunk 5 — `ConnectionLookupPort` (DP-12-g locked: A).
//
// Typed boundary that the wrapped Composio adapter calls on every
// invocation to detect missing/expired/revoked SaaS connections. The
// approval engine accepts an `ApprovalPolicyEvaluateInput.missingConnection`
// short-circuit field (Phase 09); this port is the upstream detector that
// populates that field.
//
// Decision tree (R7 — connection lookup races):
//
//   - lookup returns Ok(null)
//       → no `appConnections` row exists for (org, employee, appSlug).
//         Caller emits a `connection_required` interrupt with whatever
//         scope hints it has.
//   - lookup returns Ok({status: "active"})
//       → row exists, connection is usable. Caller proceeds.
//   - lookup returns Ok({status: "missing"|"expired"|"revoked"|"pending"})
//       → row exists, connection is unusable. Caller emits a
//         `connection_required` interrupt and may pre-fill
//         `requiredScopes` from the existing row's known scopes.
//   - lookup returns Err({kind: "validation"})
//       → programmer error (caller passed invalid args). Surface as
//         internal error.
//   - lookup returns Err({kind: "internal"|"not_found"})
//       → infra failure / Convex glitch. Surface as transient internal
//         error; caller decides retry policy.
//
// Concrete impls live OUTSIDE agent-core. Phase 14 wires the Convex impl
// over `internal.appConnections.internalGetEmployeeConnectionForToolkit`.
// This package ships an in-memory test impl in
// `in-memory-connection-lookup.ts`.
//
// The lookup MUST be invoked on every adapter call (no per-run cache —
// Phase 12 R7). Between an interrupt and resume, the user may complete
// OAuth, the row activates, and the resume re-issues the call; the
// adapter must observe the live row state at resume time.

import { z } from "zod";
import { type Result } from "neverthrow";

/**
 * Connection status discriminator. Mirrors the Composio-side
 * `ConnectedAccountStatuses` (`INITIALIZING|INITIATED|ACTIVE|FAILED|EXPIRED|INACTIVE`)
 * collapsed into the RevSmith product taxonomy used by `appConnections.status`.
 *
 * - `active`   → connection usable; caller proceeds.
 * - `pending`  → OAuth initiated but not yet active. Caller emits
 *                connection_required (the user must complete the flow).
 * - `missing`  → connection record exists but vendor reports no live
 *                connected account. Caller emits connection_required.
 * - `expired`  → connection token expired; caller emits connection_required.
 * - `revoked`  → user/admin revoked; caller emits connection_required.
 */
export const ConnectionStatusSchema = z.enum([
  "active",
  "pending",
  "missing",
  "expired",
  "revoked",
]);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

export const ConnectionLookupQuerySchema = z
  .object({
    orgId: z.string().min(1).max(64),
    employeeId: z.string().min(1).max(64),
    appSlug: z.string().min(1).max(64),
  })
  .strict();
export type ConnectionLookupQuery = z.infer<typeof ConnectionLookupQuerySchema>;

export const ConnectionLookupResultSchema = z
  .object({
    appSlug: z.string().min(1).max(64),
    connectionId: z.string().min(1).max(128),
    status: ConnectionStatusSchema,
    scopes: z.array(z.string().min(1).max(128)).max(64),
    // Optional opaque vendor account id (Composio `connectedAccountId`); may be
    // absent for non-Composio future providers.
    providerConnectedAccountId: z.string().min(1).max(128).optional(),
  })
  .strict();
export type ConnectionLookupResult = z.infer<
  typeof ConnectionLookupResultSchema
>;

export const ConnectionLookupErrorSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("validation"),
      message: z.string().max(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("not_found"),
      message: z.string().max(500),
    })
    .strict(),
  z
    .object({
      kind: z.literal("internal"),
      message: z.string().max(500),
    })
    .strict(),
]);
export type ConnectionLookupError = z.infer<typeof ConnectionLookupErrorSchema>;

/**
 * `ConnectionLookupPort` — the agent-core surface for checking the live
 * connection state of a (org, employee, appSlug) tuple.
 *
 * Implementations:
 *   - `createInMemoryConnectionLookupPort()` for unit tests (this package).
 *   - Convex adapter in apps/agent-worker / apps/web (Phase 14) — wraps
 *     `internal.appConnections.internalGetEmployeeConnectionForToolkit`.
 */
export interface ConnectionLookupPort {
  /**
   * Returns the live connection state for (orgId, employeeId, appSlug).
   * Returns `Ok(null)` when the connection does not exist (caller should
   * emit a `connection_required` interrupt). Returns
   * `Ok({status: "missing"|"expired"|...})` when a row exists but is
   * unusable (caller should emit a `connection_required` interrupt and
   * pre-fill `requiredScopes` from the existing row's known scopes).
   * Returns `Ok({status: "active"})` to proceed with execution.
   */
  lookup(
    query: ConnectionLookupQuery,
  ): Promise<Result<ConnectionLookupResult | null, ConnectionLookupError>>;
}
