import { createLocalStorageUri } from "../storage/uri";
import type { CapabilityNode, CapabilityRequest, PreviewDescriptor, SkillPackManifest } from "./index";

const now = 1778880000000;

export const exampleLocalUri = createLocalStorageUri({
  nodeId: "node_desktop_01",
  workspaceGrantId: "grant_local_01",
  fileId: "file_local_01",
});

export const exampleCapabilityNode: CapabilityNode = {
  nodeId: "node_desktop_01",
  orgId: "org_01",
  userId: "user_01",
  deviceName: "MacBook Pro",
  platform: "darwin",
  appVersion: "1.0.0",
  bridgeVersion: "1.0.0",
  status: "online",
  capabilities: [
    {
      kind: "file_operations",
      version: "1",
      methods: ["local_file.read", "local_file.write", "local_file.stat"],
      requiresHumanPresent: true,
    },
  ],
  lastSeenAt: now,
  leaseExpiresAt: now + 60_000,
  createdAt: now,
  updatedAt: now,
};

export const exampleCapabilityRequest: CapabilityRequest = {
  requestId: "req_01",
  orgId: "org_01",
  conversationId: "conv_01",
  nodeId: "node_desktop_01",
  workspaceGrantId: "grant_local_01",
  capabilityKind: "file_operations",
  method: "local_file.read",
  status: "pending",
  idempotencyKey: "workflow-step-req_01",
  params: { path: exampleLocalUri },
  createdAt: now,
  updatedAt: now,
  attempts: 0,
  maxAttempts: 3,
  unclaimedExpiresAt: now + 300_000,
};

export const examplePreviewDescriptor: PreviewDescriptor = {
  previewId: "preview_01",
  kind: "file",
  status: "ready",
  title: "Report.pdf",
  uri: exampleLocalUri,
  mimeType: "application/pdf",
  size: 12_345,
};

export const exampleSkillPackManifest: SkillPackManifest = {
  name: "local-files",
  title: "Local Files",
  version: "1.0.0",
  roleHints: ["Use for work that reads or writes user-granted local files."],
  requiredTools: ["local_file.read", "local_file.write"],
  optionalTools: ["local_file.search"],
  riskProfile: "medium",
  description: "Read and write user-granted local workspace files.",
};
