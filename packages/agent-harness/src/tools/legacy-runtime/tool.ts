// Legacy tool contract — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/tool.ts` per
// `docs/contracts/deletion-inventory.md` row 20. The `Tool<I, T>` shape is what
// the legacy runner executes and what the runtime-tool-adapter wraps for the
// live cloud/desktop registries.

import type { z } from "zod";
import type { NeedsApproval } from "./approval.js";
import type { ToolCtx } from "./ctx.js";
import type { ToolDisplay } from "./display.js";
import type { ResultShape } from "./result.js";

export type ToolFamily =
  | "file"
  | "shell"
  | "documents"
  | "artifacts"
  | "knowledge"
  | "memory"
  | "web"
  | "meta";

export type Risk = "read" | "write" | "destructive" | "external" | "meta";

export interface Tool<I, T> {
  name: string;
  label: string;
  family: ToolFamily;
  description: string;
  searchHint: string;
  aliases?: string[];

  inputSchema: z.ZodType<I>;
  outputSchema: z.ZodType<T>;

  risk: Risk;
  needsApproval: NeedsApproval<I>;
  isConcurrencySafe: boolean;
  isReadOnly: boolean;
  shouldDefer?: boolean;
  maxResultSizeChars: number;

  userFacingName(input: I): string;
  displayFor(input: I, outcome?: ResultShape<T>): ToolDisplay;
  run(input: I, ctx: ToolCtx): Promise<ResultShape<T>>;
}

export type AnyTool = Tool<unknown, unknown>;
