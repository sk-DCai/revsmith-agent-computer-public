// Legacy tool display shapes — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/display.ts` per
// `docs/contracts/deletion-inventory.md` row 20. Consumed by the legacy `Tool`
// contract (`displayFor`) and the `StreamEvent` union.

export type PreviewKind =
  | "html"
  | "markdown"
  | "pdf"
  | "docx"
  | "presentation"
  | "spreadsheet"
  | "image"
  | "text"
  | "unsupported";

export type ToolDisplay =
  | { kind: "generic"; label: string; summary: string; icon?: string }
  | { kind: "shell"; label: string; command: string }
  | { kind: "file.write"; file: string; lines?: number; bytes?: number }
  | { kind: "file.edit"; file: string; hunks?: number }
  | { kind: "file.read"; file: string; range?: [number, number] }
  | { kind: "file.mkdir"; dir: string; recursive?: boolean }
  | { kind: "file.move"; from: string; to: string; overwrote?: boolean }
  | {
      kind: "file.delete";
      file: string;
      recursive?: boolean;
      entries?: number;
      bytes?: number;
    }
  | {
      kind: "file.applyPatch";
      files: Array<{
        path: string;
        action: "add" | "update" | "delete" | "move";
        fromPath?: string;
        hunks: number;
      }>;
      stats: { filesChanged: number; additions: number; deletions: number };
    }
  | { kind: "preview"; file: string; previewKind: PreviewKind; pages?: number }
  | { kind: "convert"; from: string; to: string; format: string }
  | { kind: "search"; query: string; matches?: number }
  | { kind: "document"; file: string; pages?: number }
  | { kind: "web.search"; query: string; results?: number }
  | { kind: "web.fetch"; url: string; title?: string }
  | { kind: "connect"; service: string };

export type DisplayKind = ToolDisplay["kind"];
