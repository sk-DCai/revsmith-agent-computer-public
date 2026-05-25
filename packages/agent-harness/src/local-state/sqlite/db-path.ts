// Pure path resolution for the local-state SQLite file.
//
// The harness must not import `electron`; callers (desktop agent-host) compute
// `app.getPath('userData')` and pass the resulting directory in via `dir`.
// dependency-cruiser rule `agent-harness-not-to-electron` enforces the ban.

import path from "node:path";
import { z } from "zod";

export const DEFAULT_LOCAL_STATE_FILENAME = "revsmith-local-state.sqlite";

export const ResolveDbPathArgsSchema = z.object({
  dir: z.string().min(1, "dir is required"),
  filename: z.string().min(1).default(DEFAULT_LOCAL_STATE_FILENAME),
});

export type ResolveDbPathArgs = z.input<typeof ResolveDbPathArgsSchema>;

/**
 * Resolve the absolute path of the SQLite database file given a directory and
 * an optional filename. Throws (Zod) on empty `dir`; the SqliteStore boundary
 * catches and normalizes via `toStorageHarnessError`.
 */
export function resolveDbPath(args: ResolveDbPathArgs): string {
  const parsed = ResolveDbPathArgsSchema.parse(args);
  return path.join(parsed.dir, parsed.filename);
}
