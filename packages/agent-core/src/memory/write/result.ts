// Inline Result<T, E> type — no new runtime dependency.
//
// Phase 07 Chunk 5 (DP §"Locked decisions") elects a small inline Result over
// pulling in `neverthrow`. Downstream code (consolidation in Chunk 6 and
// Phase 08) composes against this shape, so the discriminant is a literal
// boolean `ok` to keep narrowing trivial in editors and at call sites.

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
