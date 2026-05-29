// Legacy tool-descriptor shapes — canonical home (Phase 16 M1, re-home only).
//
// Moved from `packages/tool-types/src/descriptor.ts` per
// `docs/contracts/deletion-inventory.md` row 20 (tool-types → agent-harness +
// capability-protocol: "Tool descriptor/result/event schemas move to owners").
// The descriptor is a capability/protocol shape — it describes a tool's
// capability category, privacy classification, approval policy, and runtime
// location for discovery + policy. capability-protocol is its canonical owner.
//
// capability-protocol's allowed dependency set is `[]` (see
// `.dependency-cruiser.cjs`), so the small primitive unions this descriptor
// references (`ToolFamily`, `Risk`, `NeedsApproval["kind"]`) are inlined here
// instead of imported from tool-types. The legacy `@revsmith/tool-types`
// package re-exported these descriptor symbols from here (thin forwarding shim)
// before that package was deleted in Phase 16 M2-c; capability-protocol is now
// their only home.

import type { RuntimeLocationPolicy } from "./legacy-tool-runtime-location.js";

// Inlined from `@revsmith/tool-types` `tool.ts` (`ToolFamily`, `Risk`) and
// `approval.ts` (`NeedsApproval`) to keep capability-protocol self-contained.
type LegacyToolFamily =
  | "file"
  | "shell"
  | "documents"
  | "artifacts"
  | "knowledge"
  | "memory"
  | "web"
  | "meta";

type LegacyRisk = "read" | "write" | "destructive" | "external" | "meta";

type LegacyNeedsApprovalKind = "never" | "always" | "dynamic";

export type ToolCapabilityCategory =
  | "artifact.manage"
  | "document.extract"
  | "document.preview"
  | "dependency.install"
  | "file.delete"
  | "file.edit"
  | "file.read"
  | "file.search"
  | "file.write"
  | "memory.manage"
  | "process.execute"
  | "result.read"
  | "tool.discovery"
  | "web.access";

export type ToolPrivacyClassification =
  | "public"
  | "workspace-metadata"
  | "workspace-content"
  | "command-output"
  | "external-content"
  | "user-memory"
  | "artifact-metadata"
  | "result-content";

export type ToolResultVisibility =
  | "model-visible"
  | "summary-only"
  | "artifact-reference";

export interface ToolApprovalDescriptor {
  mode: LegacyNeedsApprovalKind;
  risk: LegacyRisk;
  supportsGrantReuse: boolean;
  grantScope:
    | "none"
    | "tool"
    | "workspace-path"
    | "command"
    | "artifact"
    | "external-origin"
    | "memory";
  description: string;
  groupingKey?: string;
}

export interface ToolIODescriptor {
  kind: string;
  schema: string;
  includesLocalPaths?: boolean;
  includesFileContent?: boolean;
  includesCommandOutput?: boolean;
  includesExternalContent?: boolean;
  maxResultSizeChars?: number;
}

export interface ToolPrivacyDescriptor {
  input: ToolPrivacyClassification;
  output: ToolPrivacyClassification;
  resultVisibility: ToolResultVisibility;
  modelVisibleDescription: string;
}

export interface ToolDisplayDescriptor {
  label: string;
  icon?: string;
  summary: string;
}

export interface ToolAvailabilityDescriptor {
  status: "active" | "deferred" | "disabled";
  reason?: string;
}

export interface ToolResultPolicyDescriptor {
  visibility: ToolResultVisibility;
  maxInlineChars?: number;
  resultRefRequired?: boolean;
}

export interface ToolTaskUpdatesDescriptor {
  emitsProgress: boolean;
  emitsApproval?: boolean;
  emitsArtifacts?: boolean;
}

export interface ToolDescriptor {
  id: string;
  name: string;
  aliases?: string[];
  userLabel?: string;
  category?: ToolCapabilityCategory;
  availability?: ToolAvailabilityDescriptor;
  family: LegacyToolFamily;
  capability: ToolCapabilityCategory;
  runtime: RuntimeLocationPolicy;
  approval: ToolApprovalDescriptor;
  input: ToolIODescriptor;
  output: ToolIODescriptor;
  privacy: ToolPrivacyDescriptor;
  display: ToolDisplayDescriptor;
  description: string;
  searchHint: string;
  resultPolicy?: ToolResultPolicyDescriptor;
  taskUpdates?: ToolTaskUpdatesDescriptor;
  isReadOnly: boolean;
  isConcurrencySafe: boolean;
  shouldDefer?: boolean;
}
