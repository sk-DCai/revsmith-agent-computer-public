// Pure path resolution for the local-state SQLite file.
//
// The harness must not import `electron`; callers (desktop agent-host) compute
// `app.getPath('userData')` and pass the resulting directory in via `dir`.
// dependency-cruiser rule `agent-harness-not-to-electron` enforces the ban.

import path from "node:path";
import { z } from "zod";

export const DEFAULT_LOCAL_STATE_FILENAME = "revsmith-local-state.sqlite";

// Security H-1 (Phase 05 review): `filename` is part of the public API and
// must not allow path traversal or absolute paths. We mirror the
// `keyFilename` whitelist used in `apps/desktop/electron/agent-host/
// key-provider.ts`: letters, digits, dot, dash, underscore only; no `.` or
// `..`; capped at 64 chars. `dir` is the trusted boundary supplied by the
// agent-host (Electron `userData`); the filename must compose with it
// without escaping.
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;
const MAX_FILENAME_LEN = 64;
const SafeFilenameSchema = z
  .string()
  .min(1, "filename must not be empty")
  .max(MAX_FILENAME_LEN, "filename too long")
  .refine((s) => s !== "." && s !== "..", {
    message: "filename must not be '.' or '..'",
  })
  .refine((s) => SAFE_FILENAME_RE.test(s), {
    message:
      "filename must match /^[A-Za-z0-9._-]+$/; no path separators or other characters",
  });

export const ResolveDbPathArgsSchema = z.object({
  dir: z.string().min(1, "dir is required"),
  filename: SafeFilenameSchema.default(DEFAULT_LOCAL_STATE_FILENAME),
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
