// In-memory FileOperations — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-runtime/src/in-memory-file-ops.ts` per
// `docs/contracts/deletion-inventory.md` row 21 (tool-runtime → agent-harness).
// The legacy-runtime runner + runtime-tool-adapter tests need a real
// `FileOperations` implementation to populate `ToolCtx.files`; with
// `@revsmith/tool-runtime` deleted in M2-c, the implementation lives here. The
// type closure is the local `./operations.js` surface, not the deleted package.

import { createHash } from "node:crypto";
import picomatch from "picomatch";
import type {
  AccessMode,
  DirEntry,
  FileOperations,
  FileStat,
  GrepMatch,
  GrepOptions,
  GrepResult,
} from "./operations.js";

interface FileNode {
  bytes: Uint8Array;
  mtimeMs: number;
}

function normalize(path: string): string {
  if (!path.startsWith("/")) {
    throw makeError("validation", `path must be absolute: ${path}`);
  }
  const segments: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) {
        throw makeError("validation", `path escapes root: ${path}`);
      }
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return "/" + segments.join("/");
}

function parentOf(path: string): string {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? path : path.slice(idx + 1);
}

interface CodedError extends Error {
  code: string;
}

function makeError(code: string, message: string): CodedError {
  const e = new Error(message) as CodedError;
  e.code = code;
  return e;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string"
    ? new TextEncoder().encode(content)
    : content;
}

export function createInMemoryFileOperations(): FileOperations {
  const files = new Map<string, FileNode>();
  const dirs = new Set<string>(["/"]);

  function ensureParents(path: string): void {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur += "/" + parts[i];
      if (files.has(cur)) {
        throw makeError(
          "validation",
          `cannot create directory; file exists at ${cur}`,
        );
      }
      dirs.add(cur);
    }
    if (parts.length > 0) {
      // ensure top-level dir entry exists
      dirs.add("/" + parts[0]);
    }
  }

  function isDir(path: string): boolean {
    return dirs.has(path);
  }

  function* walkFiles(prefix: string): Generator<string> {
    const norm = prefix === "/" ? "/" : prefix + "/";
    for (const k of files.keys()) {
      if (prefix === "/" || k === prefix || k.startsWith(norm)) {
        yield k;
      }
    }
  }

  const ops: FileOperations = {
    async read(path: string): Promise<Uint8Array> {
      const p = normalize(path);
      const f = files.get(p);
      if (!f) throw makeError("not_found", `not found: ${p}`);
      return f.bytes;
    },

    async write(path: string, content: string | Uint8Array): Promise<void> {
      const p = normalize(path);
      if (dirs.has(p)) {
        throw makeError("validation", `path is a directory: ${p}`);
      }
      ensureParents(p);
      files.set(p, { bytes: toBytes(content), mtimeMs: Date.now() });
    },

    async access(path: string, _mode?: AccessMode): Promise<void> {
      const p = normalize(path);
      if (!files.has(p) && !dirs.has(p)) {
        throw makeError("not_found", `not found: ${p}`);
      }
    },

    async stat(path: string): Promise<FileStat> {
      const p = normalize(path);
      if (dirs.has(p)) {
        return { size: 0, mtimeMs: 0, isDirectory: true, sha256: "" };
      }
      const f = files.get(p);
      if (!f) throw makeError("not_found", `not found: ${p}`);
      return {
        size: f.bytes.byteLength,
        mtimeMs: f.mtimeMs,
        isDirectory: false,
        sha256: sha256(f.bytes),
      };
    },

    async list(
      path: string,
      opts?: { recursive?: boolean; limit?: number },
    ): Promise<DirEntry[]> {
      const p = normalize(path);
      if (!dirs.has(p)) throw makeError("not_found", `not a directory: ${p}`);
      const recursive = opts?.recursive ?? false;
      const limit = opts?.limit ?? Number.POSITIVE_INFINITY;
      const prefix = p === "/" ? "/" : p + "/";
      const seen = new Set<string>();
      const out: DirEntry[] = [];

      const consider = (childPath: string, isDirectory: boolean): void => {
        if (out.length >= limit) return;
        if (seen.has(childPath)) return;
        seen.add(childPath);
        const f = files.get(childPath);
        out.push({
          name: basename(childPath),
          path: childPath,
          isDirectory,
          size: f?.bytes.byteLength,
          mtimeMs: f?.mtimeMs,
        });
      };

      if (recursive) {
        for (const k of files.keys()) {
          if (p === "/" || k.startsWith(prefix)) consider(k, false);
        }
        for (const d of dirs) {
          if (d === p) continue;
          if (p === "/" || d.startsWith(prefix)) consider(d, true);
        }
      } else {
        const childDirs = new Set<string>();
        const childFiles = new Set<string>();
        for (const k of files.keys()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (!rest.includes("/")) childFiles.add(k);
          else childDirs.add(prefix + rest.split("/")[0]);
        }
        for (const d of dirs) {
          if (!d.startsWith(prefix)) continue;
          const rest = d.slice(prefix.length);
          if (rest && !rest.includes("/")) childDirs.add(d);
        }
        for (const d of childDirs) consider(d, true);
        for (const f of childFiles) consider(f, false);
      }

      return out;
    },

    async glob(
      pattern: string,
      opts?: { cwd?: string; limit?: number },
    ): Promise<string[]> {
      const cwd = opts?.cwd ? normalize(opts.cwd) : "/";
      const prefix = cwd === "/" ? "/" : cwd + "/";
      const limit = opts?.limit ?? Number.POSITIVE_INFINITY;
      const isMatch = picomatch(pattern, { dot: true });
      const out: string[] = [];
      for (const k of files.keys()) {
        if (cwd !== "/" && !k.startsWith(prefix)) continue;
        const rel = cwd === "/" ? k.slice(1) : k.slice(prefix.length);
        if (isMatch(rel)) {
          out.push(k);
          if (out.length >= limit) break;
        }
      }
      return out.sort();
    },

    async grep(opts: GrepOptions): Promise<GrepResult> {
      const cwd = opts.path ? normalize(opts.path) : "/";
      const flags = opts.caseSensitive === false ? "i" : "";
      const re = new RegExp(opts.pattern, flags);
      const multilineRe = opts.multiline
        ? new RegExp(opts.pattern, flags + "gs")
        : null;
      const isFileMatch = opts.glob ? picomatch(opts.glob, { dot: true }) : null;
      const limit = opts.limit ?? Number.POSITIVE_INFINITY;
      const offset = opts.offset ?? 0;
      const before = opts.before ?? opts.context ?? 0;
      const after = opts.after ?? opts.context ?? 0;
      const outputMode = opts.outputMode ?? "content";

      const matches: GrepMatch[] = [];
      let totalMatches = 0;
      let filesScanned = 0;
      const filesWithMatches = new Set<string>();
      const counts = new Map<string, number>();

      for (const path of walkFiles(cwd)) {
        if (isFileMatch) {
          const rel =
            cwd === "/" ? path.slice(1) : path.slice((cwd + "/").length);
          if (!isFileMatch(rel)) continue;
        }
        filesScanned++;
        const f = files.get(path);
        if (!f) continue;
        const text = new TextDecoder().decode(f.bytes);
        const lines = text.split("\n");
        if (multilineRe) {
          for (const match of text.matchAll(multilineRe)) {
            const matchedText = match[0] ?? "";
            const index = match.index ?? 0;
            totalMatches++;
            filesWithMatches.add(path);
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (outputMode === "content") {
              if (totalMatches > offset && matches.length < limit) {
                const line = text.slice(0, index).split("\n").length;
                const matchedLineCount = matchedText.split("\n").length;
                const endLine = line + matchedLineCount - 1;
                matches.push({
                  path,
                  line,
                  text: matchedText,
                  before:
                    before > 0
                      ? lines.slice(Math.max(0, line - 1 - before), line - 1)
                      : undefined,
                  after:
                    after > 0
                      ? lines.slice(endLine, endLine + after)
                      : undefined,
                });
              }
            }
            if (matchedText === "") multilineRe.lastIndex++;
          }
          continue;
        }
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? "";
          if (re.test(line)) {
            totalMatches++;
            filesWithMatches.add(path);
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (outputMode === "content") {
              if (totalMatches > offset && matches.length < limit) {
                matches.push({
                  path,
                  line: i + 1,
                  text: line,
                  before:
                    before > 0
                      ? lines.slice(Math.max(0, i - before), i)
                      : undefined,
                  after:
                    after > 0
                      ? lines.slice(i + 1, i + 1 + after)
                      : undefined,
                });
              }
            }
          }
        }
      }

      let truncated = false;
      if (outputMode === "files_with_matches") {
        const arr = [...filesWithMatches].sort();
        const sliced = arr.slice(offset, offset + (limit === Number.POSITIVE_INFINITY ? arr.length : limit));
        truncated = sliced.length < arr.length;
        return {
          matches: sliced.map((p) => ({ path: p, line: 0, text: "" })),
          totalMatches: arr.length,
          filesScanned,
          truncated,
        };
      }
      if (outputMode === "count") {
        return {
          matches: [],
          counts: [...counts.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([path, count]) => ({ path, count })),
          totalMatches,
          filesScanned,
          truncated: false,
        };
      }
      truncated = totalMatches > matches.length + offset;
      return { matches, totalMatches, filesScanned, truncated };
    },

    async remove(
      path: string,
      opts?: { recursive?: boolean },
    ): Promise<void> {
      const p = normalize(path);
      if (files.has(p)) {
        files.delete(p);
        return;
      }
      if (dirs.has(p)) {
        if (!opts?.recursive) {
          throw makeError(
            "validation",
            `cannot remove directory without recursive: ${p}`,
          );
        }
        const prefix = p === "/" ? "/" : p + "/";
        for (const k of [...files.keys()]) {
          if (k.startsWith(prefix)) files.delete(k);
        }
        for (const d of [...dirs]) {
          if (d === p || d.startsWith(prefix)) dirs.delete(d);
        }
        return;
      }
      throw makeError("not_found", `not found: ${p}`);
    },

    async mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
      const p = normalize(path);
      if (files.has(p)) {
        throw makeError("validation", `file exists at ${p}`);
      }
      if (dirs.has(p)) return;
      if (opts?.recursive) {
        ensureParents(p);
        dirs.add(p);
        return;
      }
      const parent = parentOf(p);
      if (!dirs.has(parent)) {
        throw makeError("not_found", `parent does not exist: ${parent}`);
      }
      dirs.add(p);
    },

    async move(
      from: string,
      to: string,
      opts?: { overwrite?: boolean },
    ): Promise<void> {
      const a = normalize(from);
      const b = normalize(to);
      const overwrite = opts?.overwrite === true;
      if (files.has(a)) {
        if (!overwrite && (files.has(b) || dirs.has(b))) {
          throw makeError("already_exists", `destination exists: ${b}`);
        }
        ensureParents(b);
        const node = files.get(a);
        if (!node) throw makeError("not_found", `not found: ${a}`);
        files.delete(a);
        files.set(b, { ...node, mtimeMs: Date.now() });
        return;
      }
      if (dirs.has(a)) {
        if (!overwrite && (files.has(b) || dirs.has(b))) {
          throw makeError("already_exists", `destination exists: ${b}`);
        }
        const prefixA = a === "/" ? "/" : a + "/";
        ensureParents(b);
        dirs.add(b);
        for (const k of [...files.keys()]) {
          if (k.startsWith(prefixA)) {
            const node = files.get(k);
            if (!node) continue;
            const newKey = b + k.slice(a.length);
            files.delete(k);
            files.set(newKey, node);
          }
        }
        for (const d of [...dirs]) {
          if (d === a) continue;
          if (d.startsWith(prefixA)) {
            const newD = b + d.slice(a.length);
            dirs.delete(d);
            dirs.add(newD);
          }
        }
        dirs.delete(a);
        return;
      }
      throw makeError("not_found", `not found: ${a}`);
    },
  };

  // Helper used by the in-memory impl: ensure root mkdir parents work cleanly.
  void isDir;

  return ops;
}
