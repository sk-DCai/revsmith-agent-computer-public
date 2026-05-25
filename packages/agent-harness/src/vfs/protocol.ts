// VFS protocol: typed boundary for every backend in the system.
//
// Per docs/contracts/vfs-contract.md, the VFS presents files, result refs,
// artifacts, local workspace grants, scratch, and conversation history through
// one protocol. Phase 04 ships interfaces + Zod schemas only. Real backends
// live in `packages/capabilities` and Phase 05/06/13.
//
// All schemas are bounded (max array lengths, max string lengths) so a hostile
// backend cannot blow out a downstream consumer just by returning a giant
// payload at the protocol layer.

import { type Result } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";

// Canonical roots. Local backends MAY accept additional compatibility prefixes
// (see vfs-contract.md), but the protocol-level dispatch uses these.
export const VFS_ROOTS = [
  "/workspace",
  "/scratch",
  "/artifacts",
  "/result_refs",
  "/conversation_history",
  "/skills",
] as const;

export type VfsRoot = (typeof VFS_ROOTS)[number];

// SECURITY: reject path-traversal at the protocol layer so a hostile path that
// passes here cannot escape a future concrete backend's root. We forbid:
//   - leading non-`/` characters
//   - any `..` segment (`/foo/../etc` or trailing `/..`)
//   - null bytes (CWE-22 percent-encoded counterparts must be normalized at the
//     backend; the protocol layer rejects the raw `\0` byte unconditionally).
// Path normalization (collapsing `///` etc.) belongs to the backend.
export const VfsPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .regex(
    /^\/(?!.*\/\.\.(?:\/|$))(?!.*\.\.\/$)(?!.*\0)[^\0]*$/,
    "VFS path must start with / and must not contain .. segments or null bytes",
  );

export type VfsPath = z.infer<typeof VfsPathSchema>;

// --- ls -----------------------------------------------------------------------

const LsEntryKindSchema = z.enum(["file", "directory", "result_ref", "other"]);

const LsEntrySchema = z.object({
  name: z.string().min(1).max(512),
  path: VfsPathSchema,
  kind: LsEntryKindSchema,
  byteSize: z.number().int().nonnegative().optional(),
  mediaType: z.string().max(128).optional(),
});

export const LsResultSchema = z.object({
  entries: z.array(LsEntrySchema).max(1000),
});

export type LsResult = z.infer<typeof LsResultSchema>;

// --- read ---------------------------------------------------------------------

export const ReadResultSchema = z.object({
  path: VfsPathSchema,
  // Backends MAY return a result-ref id rather than bytes when the body is
  // large; consumers route through the ref store to actually read.
  refId: z.string().min(1).optional(),
  bytes: z.instanceof(Uint8Array).optional(),
  mediaType: z.string().max(128).optional(),
  byteSize: z.number().int().nonnegative().optional(),
});

export type ReadResult = z.infer<typeof ReadResultSchema>;

// --- write --------------------------------------------------------------------

export const WriteInputSchema = z.object({
  path: VfsPathSchema,
  bytes: z.instanceof(Uint8Array),
  mediaType: z.string().max(128).optional(),
  // If true, the backend MUST refuse if the path exists.
  exclusive: z.boolean().default(false),
});

export type WriteInput = z.infer<typeof WriteInputSchema>;

// --- edit ---------------------------------------------------------------------

const EditOperationSchema = z.object({
  // Conservative defaults: backends MAY support richer edit semantics under a
  // capability flag. The bounded-replace form is the only one universally
  // implementable.
  range: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  }),
  replacement: z.string().max(1_000_000),
});

export const EditInputSchema = z.object({
  path: VfsPathSchema,
  operations: z.array(EditOperationSchema).min(1).max(64),
});

export type EditInput = z.infer<typeof EditInputSchema>;

// --- glob ---------------------------------------------------------------------

export const GlobInputSchema = z.object({
  base: VfsPathSchema,
  pattern: z.string().min(1).max(1024),
  limit: z.number().int().positive().max(1000).default(200),
});

export type GlobInput = z.infer<typeof GlobInputSchema>;

export const GlobResultSchema = z.object({
  paths: z.array(VfsPathSchema).max(1000),
  truncated: z.boolean().default(false),
});

export type GlobResult = z.infer<typeof GlobResultSchema>;

// --- grep ---------------------------------------------------------------------

export const GrepInputSchema = z.object({
  base: VfsPathSchema,
  pattern: z.string().min(1).max(1024),
  // Plain substring match by default; backends MAY support regex via a flag.
  isRegex: z.boolean().default(false),
  limit: z.number().int().positive().max(1000).default(200),
});

export type GrepInput = z.infer<typeof GrepInputSchema>;

const GrepHitSchema = z.object({
  path: VfsPathSchema,
  line: z.number().int().nonnegative(),
  preview: z.string().max(1024),
});

export const GrepResultSchema = z.object({
  hits: z.array(GrepHitSchema).max(1000),
  truncated: z.boolean().default(false),
});

export type GrepResult = z.infer<typeof GrepResultSchema>;

// --- backends -----------------------------------------------------------------

export interface VfsBackend {
  ls(path: string): Promise<Result<LsResult, HarnessError>>;
  read(path: string): Promise<Result<ReadResult, HarnessError>>;
  write(input: WriteInput): Promise<Result<void, HarnessError>>;
  edit(input: EditInput): Promise<Result<void, HarnessError>>;
  glob(input: GlobInput): Promise<Result<GlobResult, HarnessError>>;
  grep(input: GrepInput): Promise<Result<GrepResult, HarnessError>>;
}

export interface SandboxExecuteInput {
  readonly command: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}

export interface SandboxExecuteResult {
  readonly stdoutRefId: string;
  readonly stderrRefId: string;
  readonly exitCode: number;
  readonly durationMs: number;
}

export interface SandboxBackend extends VfsBackend {
  execute(
    input: SandboxExecuteInput,
  ): Promise<Result<SandboxExecuteResult, HarnessError>>;
}
