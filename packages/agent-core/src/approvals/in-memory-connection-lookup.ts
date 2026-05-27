// Phase 12 / Chunk 5 — in-memory `ConnectionLookupPort` for unit tests.
//
// Mirrors the seed/lookup pattern used by `in-memory-grant-port.ts`.
// Production callers use a Convex adapter (Phase 14) that wraps
// `internal.appConnections.internalGetEmployeeConnectionForToolkit`.
//
// Idempotent: `seed` overwrites prior seeds for the same key. No clock
// dependency — `status` is whatever the seed declares; tests that want
// to simulate expiration just seed `expired`.

import { err, ok, type Result } from "neverthrow";
import {
  type ConnectionLookupError,
  type ConnectionLookupPort,
  type ConnectionLookupQuery,
  ConnectionLookupQuerySchema,
  type ConnectionLookupResult,
  ConnectionLookupResultSchema,
} from "./connection-lookup-port.js";

export interface InMemoryConnectionLookupPort extends ConnectionLookupPort {
  /**
   * Seed a single connection row keyed by `(orgId, employeeId, appSlug)`.
   * Overwrites any existing seed for the same key. Validates shape via
   * `ConnectionLookupResultSchema` so tests don't pass malformed data.
   */
  seed(
    query: ConnectionLookupQuery,
    result: ConnectionLookupResult,
  ): void;
  /** Remove a previously-seeded row (returns true when removed). */
  unseed(query: ConnectionLookupQuery): boolean;
  /** Inspect current seeded rows (read-only snapshot). */
  list(): ReadonlyArray<{
    readonly query: ConnectionLookupQuery;
    readonly result: ConnectionLookupResult;
  }>;
}

interface SeedEntry {
  readonly query: ConnectionLookupQuery;
  readonly result: ConnectionLookupResult;
}

function keyOf(query: ConnectionLookupQuery): string {
  return `${query.orgId}:${query.employeeId}:${query.appSlug}`;
}

export function createInMemoryConnectionLookupPort(): InMemoryConnectionLookupPort {
  const rows = new Map<string, SeedEntry>();

  const port: InMemoryConnectionLookupPort = {
    seed(query, result) {
      const validatedQuery = ConnectionLookupQuerySchema.parse(query);
      const validatedResult = ConnectionLookupResultSchema.parse(result);
      rows.set(keyOf(validatedQuery), {
        query: validatedQuery,
        result: validatedResult,
      });
    },

    unseed(query) {
      const validatedQuery = ConnectionLookupQuerySchema.parse(query);
      return rows.delete(keyOf(validatedQuery));
    },

    list() {
      return Array.from(rows.values());
    },

    async lookup(
      query,
    ): Promise<
      Result<ConnectionLookupResult | null, ConnectionLookupError>
    > {
      const parsed = ConnectionLookupQuerySchema.safeParse(query);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        const path = first ? first.path.map(String).join(".") : "query";
        const message = first ? first.message : "invalid query";
        return err({
          kind: "validation",
          message: `connection lookup query invalid: ${path}: ${message}`,
        });
      }
      const entry = rows.get(keyOf(parsed.data));
      if (entry === undefined) {
        return ok(null);
      }
      return ok(entry.result);
    },
  };

  return port;
}
