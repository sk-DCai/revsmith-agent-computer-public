// Legacy tool stream events — agent-harness canonical home (Phase 16 M2-c).
//
// Inlined from `packages/tool-types/src/events.ts` per
// `docs/contracts/deletion-inventory.md` row 20. The `StreamEvent` union is
// what the legacy runner emits and what the runtime-tool-adapter forwards.

import type { ToolDisplay } from "./display.js";
import type { ResultShape } from "./result.js";

export type ApprovalStatus = "pending" | "approved" | "denied" | "resubmitted";
export type ApprovalVariant = "tool" | "connect";

export type StreamEvent =
  | { kind: "reasoning"; id: string; text: string; final?: boolean }
  | {
      kind: "tool.start";
      id: string;
      tool: string;
      display: ToolDisplay;
      args: unknown;
    }
  | {
      kind: "tool.progress";
      id: string;
      tool: string;
      display?: ToolDisplay;
      phase?: string;
    }
  | {
      kind: "tool.result";
      id: string;
      tool: string;
      display?: ToolDisplay;
      result: ResultShape<unknown>;
    }
  | {
      kind: "approval";
      id: string;
      tool: string;
      args: unknown;
      variant: ApprovalVariant;
      serviceLabel?: string;
      status: ApprovalStatus;
      editedArgs?: unknown;
    }
  | {
      kind: "approval.resubmit";
      id: string;
      approvalId: string;
      tool: string;
      args: unknown;
    }
  | {
      kind: "attachment";
      id: string;
      path: string;
      title: string;
      mime: string;
      durable: boolean;
    };

export type StreamEventKind = StreamEvent["kind"];
