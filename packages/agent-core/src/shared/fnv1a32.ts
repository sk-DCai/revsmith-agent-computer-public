// Phase 08: shared FNV-1a 32-bit hash used by handlers that need a
// deterministic positive integer to feed into
// `ProjectionQueueItemSchema.seq` (which requires `int().positive()`).
//
// Each handler builds a string key encoding its own dedup namespace
// (e.g. `todo:${todoId}:promote`, `outbound:${runId}:${msgId}:${binding}`)
// so the hash key-space is partitioned by intent.

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * 32-bit FNV-1a hash. Returns an unsigned 32-bit integer + 1 so the
 * result is always strictly positive (callers feed it into a Zod
 * `int().positive()` field).
 */
export function fnv1a32(input: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0) + 1;
}
