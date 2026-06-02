// Composite VFS backend + noop backend.
//
// Per DP-04-f (LOCKED), Phase 04 ships the protocol + a longest-prefix
// composite router + a noop backend. Real backends live in
// `packages/capabilities` and Phase 05/06/13.
//
// Routing rule: pick the route whose prefix is the longest match for the
// supplied path. If no route matches, return `validation_error` so the caller
// can surface a typed boundary failure instead of throwing.

import { type Result, err, ok } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import {
  type EditInput,
  type GlobInput,
  type GlobResult,
  type GrepInput,
  type GrepResult,
  type LsResult,
  type ReadResult,
  type StatResult,
  EditInputSchema,
  GlobInputSchema,
  GrepInputSchema,
  type VfsBackend,
  VfsPathSchema,
  type WriteInput,
  WriteInputSchema,
} from "./protocol.js";

function validationError(path: string, message: string): HarnessError {
  return {
    kind: "validation_error",
    path: [path],
    message,
  };
}

function parsePath(path: string): Result<string, HarnessError> {
  const parsed = VfsPathSchema.safeParse(path);
  if (!parsed.success) {
    return err(
      validationError(
        "path",
        parsed.error.issues[0]?.message ?? "invalid VFS path",
      ),
    );
  }
  return ok(parsed.data);
}

function pickRoute(
  routes: Readonly<Record<string, VfsBackend>>,
  path: string,
): { prefix: string; backend: VfsBackend } | undefined {
  let bestPrefix: string | undefined;
  let bestBackend: VfsBackend | undefined;
  for (const [prefix, backend] of Object.entries(routes)) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      if (bestPrefix === undefined || prefix.length > bestPrefix.length) {
        bestPrefix = prefix;
        bestBackend = backend;
      }
    }
  }
  if (bestPrefix === undefined || bestBackend === undefined) {
    return undefined;
  }
  return { prefix: bestPrefix, backend: bestBackend };
}

function unroutedError(path: string): HarnessError {
  return {
    kind: "validation_error",
    path: ["path"],
    message: `no VFS route matches: ${path}`,
  };
}

export function createCompositeBackend(
  routes: Readonly<Record<string, VfsBackend>>,
): VfsBackend {
  return {
    async ls(path: string): Promise<Result<LsResult, HarnessError>> {
      const parsedPath = parsePath(path);
      if (parsedPath.isErr()) return err(parsedPath.error);
      const picked = pickRoute(routes, parsedPath.value);
      if (picked === undefined) {
        return err(unroutedError(parsedPath.value));
      }
      return picked.backend.ls(parsedPath.value);
    },
    async stat(path: string): Promise<Result<StatResult, HarnessError>> {
      const parsedPath = parsePath(path);
      if (parsedPath.isErr()) return err(parsedPath.error);
      const picked = pickRoute(routes, parsedPath.value);
      if (picked === undefined) {
        return err(unroutedError(parsedPath.value));
      }
      return picked.backend.stat(parsedPath.value);
    },
    async read(path: string): Promise<Result<ReadResult, HarnessError>> {
      const parsedPath = parsePath(path);
      if (parsedPath.isErr()) return err(parsedPath.error);
      const picked = pickRoute(routes, parsedPath.value);
      if (picked === undefined) {
        return err(unroutedError(parsedPath.value));
      }
      return picked.backend.read(parsedPath.value);
    },
    async write(input: WriteInput): Promise<Result<void, HarnessError>> {
      const parsed = WriteInputSchema.safeParse(input);
      if (!parsed.success) {
        return err(
          validationError(
            "input",
            parsed.error.issues[0]?.message ?? "invalid VFS write input",
          ),
        );
      }
      const picked = pickRoute(routes, parsed.data.path);
      if (picked === undefined) {
        return err(unroutedError(parsed.data.path));
      }
      return picked.backend.write(parsed.data);
    },
    async edit(input: EditInput): Promise<Result<void, HarnessError>> {
      const parsed = EditInputSchema.safeParse(input);
      if (!parsed.success) {
        return err(
          validationError(
            "input",
            parsed.error.issues[0]?.message ?? "invalid VFS edit input",
          ),
        );
      }
      const picked = pickRoute(routes, parsed.data.path);
      if (picked === undefined) {
        return err(unroutedError(parsed.data.path));
      }
      return picked.backend.edit(parsed.data);
    },
    async glob(
      input: GlobInput,
    ): Promise<Result<GlobResult, HarnessError>> {
      const parsed = GlobInputSchema.safeParse(input);
      if (!parsed.success) {
        return err(
          validationError(
            "input",
            parsed.error.issues[0]?.message ?? "invalid VFS glob input",
          ),
        );
      }
      const picked = pickRoute(routes, parsed.data.base);
      if (picked === undefined) {
        return err(unroutedError(parsed.data.base));
      }
      return picked.backend.glob(parsed.data);
    },
    async grep(
      input: GrepInput,
    ): Promise<Result<GrepResult, HarnessError>> {
      const parsed = GrepInputSchema.safeParse(input);
      if (!parsed.success) {
        return err(
          validationError(
            "input",
            parsed.error.issues[0]?.message ?? "invalid VFS grep input",
          ),
        );
      }
      const picked = pickRoute(routes, parsed.data.base);
      if (picked === undefined) {
        return err(unroutedError(parsed.data.base));
      }
      return picked.backend.grep(parsed.data);
    },
  };
}

function notImplemented(method: string): HarnessError {
  return {
    kind: "tool_error",
    toolName: "noop_vfs",
    code: "not_implemented",
    message: `noop VFS backend does not implement ${method}`,
  };
}

export function createNoopVfsBackend(): VfsBackend {
  return {
    async ls(): Promise<Result<LsResult, HarnessError>> {
      return err(notImplemented("ls"));
    },
    async stat(): Promise<Result<StatResult, HarnessError>> {
      return err(notImplemented("stat"));
    },
    async read(): Promise<Result<ReadResult, HarnessError>> {
      return err(notImplemented("read"));
    },
    async write(): Promise<Result<void, HarnessError>> {
      return err(notImplemented("write"));
    },
    async edit(): Promise<Result<void, HarnessError>> {
      return err(notImplemented("edit"));
    },
    async glob(): Promise<Result<GlobResult, HarnessError>> {
      return err(notImplemented("glob"));
    },
    async grep(): Promise<Result<GrepResult, HarnessError>> {
      return err(notImplemented("grep"));
    },
  };
}
