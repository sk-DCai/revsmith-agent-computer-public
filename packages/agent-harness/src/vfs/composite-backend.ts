// Composite VFS backend + noop backend.
//
// Per DP-04-f (LOCKED), Phase 04 ships the protocol + a longest-prefix
// composite router + a noop backend. Real backends live in
// `packages/capabilities` and Phase 05/06/13.
//
// Routing rule: pick the route whose prefix is the longest match for the
// supplied path. If no route matches, return `validation_error` so the caller
// can surface a typed boundary failure instead of throwing.

import { type Result, err } from "neverthrow";
import type { HarnessError } from "../runtime/errors.js";
import {
  type EditInput,
  type GlobInput,
  type GlobResult,
  type GrepInput,
  type GrepResult,
  type LsResult,
  type ReadResult,
  type VfsBackend,
  type WriteInput,
} from "./protocol.js";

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
      const picked = pickRoute(routes, path);
      if (picked === undefined) {
        return err(unroutedError(path));
      }
      return picked.backend.ls(path);
    },
    async read(path: string): Promise<Result<ReadResult, HarnessError>> {
      const picked = pickRoute(routes, path);
      if (picked === undefined) {
        return err(unroutedError(path));
      }
      return picked.backend.read(path);
    },
    async write(input: WriteInput): Promise<Result<void, HarnessError>> {
      const picked = pickRoute(routes, input.path);
      if (picked === undefined) {
        return err(unroutedError(input.path));
      }
      return picked.backend.write(input);
    },
    async edit(input: EditInput): Promise<Result<void, HarnessError>> {
      const picked = pickRoute(routes, input.path);
      if (picked === undefined) {
        return err(unroutedError(input.path));
      }
      return picked.backend.edit(input);
    },
    async glob(
      input: GlobInput,
    ): Promise<Result<GlobResult, HarnessError>> {
      const picked = pickRoute(routes, input.base);
      if (picked === undefined) {
        return err(unroutedError(input.base));
      }
      return picked.backend.glob(input);
    },
    async grep(
      input: GrepInput,
    ): Promise<Result<GrepResult, HarnessError>> {
      const picked = pickRoute(routes, input.base);
      if (picked === undefined) {
        return err(unroutedError(input.base));
      }
      return picked.backend.grep(input);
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

