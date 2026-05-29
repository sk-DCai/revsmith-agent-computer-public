// Legacy tool execution context — agent-harness canonical home
// (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/ctx.ts` per
// `docs/contracts/deletion-inventory.md` row 20. `ToolCtx` is the runtime
// context the legacy runner threads into every `Tool.run`.

import type { StreamEvent } from "./events.js";
import type { FileOperations, ProcessOperations } from "./operations.js";
import type { ResultRefStore } from "./result.js";

export interface ToolCtx {
  signal: AbortSignal;
  orgId: string;
  employeeId: string;
  userId: string;
  taskId?: string;
  conversationId?: string;
  files: FileOperations;
  process?: ProcessOperations;
  resultRefs?: ResultRefStore;
  emit: (event: StreamEvent) => Promise<void>;
}
