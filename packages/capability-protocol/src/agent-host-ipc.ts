// Agent-host IPC schemas (DP-14-a, DP-14-h).
//
// Phase 14 Chunk 1 lands the Zod request/response shapes for the eight
// agent-host IPC channels listed in
// `docs/contracts/agent-host-ipc-contract.md`. Each pair mirrors the existing
// `agentHostGetStatusRequestSchema` / `agentHostGetStatusResponseSchema`
// patterns in `./index.ts` so the dispatcher in
// `apps/desktop/electron/agent-host/` can validate inputs and outputs at the
// IPC seam.
//
// Cross-package imports: `packages/capability-protocol` has `allowed: []`
// (see `.dependency-cruiser.cjs`) so this module mirrors the harness's
// `ResultRefStorageSchema` shape locally rather than importing it. The
// agent-host runtime that owns the harness re-validates with the harness's
// own schema at write-time.

import { z } from "zod";

// 8 MiB cap for VFS reads/writes and result-ref bodies. Mirrors the
// `MAX_RESULT_READ_BYTES` constant from Phase 06 capabilities and keeps every
// IPC payload bounded.
export const MAX_VFS_READ_BYTES = 8 * 1024 * 1024;

// Method-name strings used by the agent-host stdin/stdout JSON-RPC protocol.
// `dot.case` per `docs/contracts/naming-and-style-contract.md`.
export const agentHostIpcMethods = {
  startRun: "agentHost.startRun",
  cancelRun: "agentHost.cancelRun",
  executeTool: "agentHost.executeTool",
  resumeApprovedTool: "agentHost.resumeApprovedTool",
  readVfs: "agentHost.readVfs",
  writeVfs: "agentHost.writeVfs",
  createResultRef: "agentHost.createResultRef",
  readResultRef: "agentHost.readResultRef",
  promoteResultRef: "agentHost.promoteResultRef",
  flushProjection: "agentHost.flushProjection",
  // P1 (message-persistence rebuild): renderer reads the transcript from the
  // local SQLite `messages` read model through this method (contract §3 — the
  // desktop never renders directly from Convex).
  listLocalMessages: "localMessages.listByConversation",
} as const;

export type AgentHostIpcMethod =
  (typeof agentHostIpcMethods)[keyof typeof agentHostIpcMethods];

// VFS path validator. Mirrors the regex in
// `packages/agent-harness/src/vfs/protocol.ts` (`VfsPathSchema`):
// must start with `/`; must not contain `..` segments; must not contain null
// bytes. The harness re-validates at the backend boundary.
const vfsPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .regex(
    /^\/(?!.*\/\.\.(?:\/|$))(?!.*\.\.\/$)(?!.*\0)[^\0]*$/,
    "VFS path must start with / and must not contain .. segments or null bytes",
  );

// Workspace grant payload (DP-14-h). Shape-compatible with
// `WorkspaceGrant` from `apps/desktop/src/types.ts`. Declared locally because
// `capability-protocol` cannot depend on `apps/desktop` (no app-to-app)
// nor on `@revsmith/agent-harness` (capability-protocol allowed: []).
export const workspaceGrantSchema = z.object({
  workspaceGrantId: z.string().min(1),
  nodeId: z.string().min(1),
  rootDir: z.string().min(1),
  permissions: z.object({
    read: z.boolean(),
    write: z.boolean(),
    shell: z.boolean(),
  }),
});

export type WorkspaceGrant = z.infer<typeof workspaceGrantSchema>;

// Local mirror of the harness's `ResultRefStorageSchema` discriminated union.
// JSDoc cross-reference: must remain shape-compatible with
// `ResultRefStorageSchema` in `@revsmith/agent-harness` (see
// `packages/agent-harness/src/vfs/result-ref-types.ts`). The agent-host
// re-validates with the harness schema at the persistence boundary.
export const resultRefStorageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("local_state"),
    agentHostId: z.string().min(1),
    localRefId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("convex_storage"),
    storageId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("cloud_blob"),
    key: z.string().min(1),
  }),
  z.object({
    kind: z.literal("desktop_file"),
    grantId: z.string().min(1),
    path: z.string().min(1),
  }),
]);

export type ResultRefStorage = z.infer<typeof resultRefStorageSchema>;

// Generic typed-failure shape used across every response. The agent-host
// emits this on schema failure, capability failure, or wrapper errors. The
// underlying harness `HarnessError` / `ToolError` is re-validated by the
// agent-host before being collapsed into this IPC-safe shape.
const ipcErrorSchema = z.object({
  kind: z.string().min(1).max(64),
  message: z.string().max(2000),
});

export type IpcError = z.infer<typeof ipcErrorSchema>;

// Tool-name validator. Matches the `^[a-z][a-z0-9_]{1,62}$` rule used by
// Phase 06 capabilities (verb-first short snake_case).
const toolNameSchema = z.string().regex(/^[a-z][a-z0-9_]{1,62}$/);

// agentRunId validator. Restricts to URL-safe alphanumeric + underscore/hyphen
// so the value can never contain the `|` separator used in the HMAC payload
// (prevents separator-collision token forgery). Max 128 chars bounds memory
// and HMAC input size.
const agentRunIdSchema = z.string().min(1).max(128).regex(
  /^[A-Za-z0-9_-]+$/,
  "agentRunId must be alphanumeric/underscore/hyphen only",
);

// modelRoute validator. Must be "provider/modelId" format to prevent
// injection of URLs, filesystem paths, or arbitrary strings into the
// DurableAgent constructor.
const modelRouteSchema = z.string().min(1).max(128).regex(
  /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.:-]+$/,
  "modelRoute must be 'provider/modelId' format",
);

// agentHost.startRun --------------------------------------------------------
//
// Pre-Phase 16 Work Item 2: extended with `userPrompt`, `messages`,
// `inputMessageId`, `hasAttachments`, `taskId`, `localFileWorkspaceGrantId`,
// and `localFileNodeId` so the agent-host can run a real turn through the
// shared `runAgentTurn`. This is a pre-launch breaking IPC change — old
// renderer code shipping bare start-run requests without a prompt is
// rejected at the Zod boundary. No compat shim.

// Bounded shape for the AI SDK `ModelMessage` we carry across IPC. The
// agent-host validates structure here and the turn loop re-imports the AI
// SDK type at the in-process boundary. We intentionally keep this loose
// (the AI SDK shape evolves per version) and let the loop's downstream
// types narrow it.
const ipcModelMessageSchema = z
  .object({
    role: z.enum(["system", "user", "assistant", "tool"]),
    // `content` may be a string or an array of typed parts depending on
    // role. We bound the total JSON size by limiting the message array
    // length on the outer schema.
    content: z.unknown(),
  })
  .passthrough();

export const agentHostStartRunRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  agentThreadId: z.string().min(1),
  conversationId: z.string().min(1),
  /**
   * P2 — the authenticated tenant the run is scoped to. The desktop MAIN
   * process stamps this from the signed-in auth state
   * (`services.auth.getState().orgId`, derived from the Clerk JWT `org_id`
   * claim) before forwarding to the agent-host child, OVERRIDING any value a
   * renderer supplied. It is therefore authenticated, never attacker-supplied:
   * the agent-host child re-validates it here, but tenant isolation rests on
   * the main-process stamp, not on renderer-supplied input. Replaces the old
   * `org:${conversationId}` synthetic fallback.
   */
  orgId: z.string().min(1),
  employeeId: z.string().min(1),
  modelRoute: modelRouteSchema,
  // PR-28 review MED-2 (sec): cap grants array — other array fields on this
  // schema have explicit `.max(...)`, this one was missed.
  grants: z.array(workspaceGrantSchema).max(64),
  skills: z.array(z.string().min(1)).max(100),
  memoryRefs: z.array(z.string().min(1)).max(100),
  // Work Item 2 — start-run carries everything `runAgentTurn` needs.
  /** User prompt text for this turn. */
  userPrompt: z.string().max(32_000),
  /** Already-persisted inbound message id. The loop does NOT re-persist it. */
  inputMessageId: z.string().min(1).max(128),
  /** Whether the inbound message carried attachment descriptors. */
  hasAttachments: z.boolean(),
  /**
   * Compacted thread history the runtime supplies up front so the
   * agent-host does not need to round-trip Convex from inside a process
   * boundary. Capped at 200 messages to keep IPC payloads bounded; the
   * desktop history reader trims to this window before sending.
   */
  messages: z.array(ipcModelMessageSchema).max(200).default([]),
  /** Product task row id when this turn is part of a promoted/external task. */
  taskId: z.string().min(1).max(128).optional(),
  /** Active workspace grant used for local-file tool dispatch. */
  localFileWorkspaceGrantId: z.string().min(1).max(128).optional(),
  /** Desktop capability node used for local-file tool dispatch. */
  localFileNodeId: z.string().min(1).max(128).optional(),
});

export type AgentHostStartRunRequest = z.infer<
  typeof agentHostStartRunRequestSchema
>;

/**
 * P2 — the renderer-facing slice of the start-run request. The renderer builds
 * everything EXCEPT `orgId`; the desktop main process stamps the authenticated
 * tenant from the signed-in auth state before parsing the full
 * `agentHostStartRunRequestSchema` and forwarding to the agent-host child. This
 * makes it structurally impossible for a renderer to choose its own tenant.
 */
export type AgentHostStartRunRendererRequest = Omit<
  AgentHostStartRunRequest,
  "orgId"
>;

export const agentHostStartRunResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    runHandle: z.object({
      agentRunId: agentRunIdSchema,
      startedAt: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostStartRunResponse = z.infer<
  typeof agentHostStartRunResponseSchema
>;

export function parseAgentHostStartRunRequest(
  value: unknown,
): AgentHostStartRunRequest {
  return agentHostStartRunRequestSchema.parse(value);
}

export function parseAgentHostStartRunResponse(
  value: unknown,
): AgentHostStartRunResponse {
  return agentHostStartRunResponseSchema.parse(value);
}

// agentHost.cancelRun -------------------------------------------------------

export const agentHostCancelRunRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  reason: z.string().max(500),
});

export type AgentHostCancelRunRequest = z.infer<
  typeof agentHostCancelRunRequestSchema
>;

export const agentHostCancelRunResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    alreadyTerminal: z.boolean().optional(),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostCancelRunResponse = z.infer<
  typeof agentHostCancelRunResponseSchema
>;

export function parseAgentHostCancelRunRequest(
  value: unknown,
): AgentHostCancelRunRequest {
  return agentHostCancelRunRequestSchema.parse(value);
}

export function parseAgentHostCancelRunResponse(
  value: unknown,
): AgentHostCancelRunResponse {
  return agentHostCancelRunResponseSchema.parse(value);
}

// agentHost.executeTool -----------------------------------------------------

export const agentHostExecuteToolRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  seq: z.number().int().nonnegative(),
  toolName: toolNameSchema,
  // Tool input shape is determined per-tool. The agent-host re-validates with
  // the tool's input schema before invocation.
  input: z.unknown(),
  approvalGrantToken: z.string().max(256).optional(),
});

export type AgentHostExecuteToolRequest = z.infer<
  typeof agentHostExecuteToolRequestSchema
>;

export const agentHostExecuteToolResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    // Mirrors the harness `ToolResultEnvelopeSchema`. The agent-host validates
    // with the harness schema at write-time; consumers re-validate at the
    // renderer-bound seam.
    envelope: z.unknown(),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
    // When error.kind === "interrupt_required", this holds the typed
    // interrupt payload. Validated against
    // `InterruptCreatedPayloadSchema` from `@revsmith/agent-harness` by the
    // consumer.
    interrupt: z.unknown().optional(),
  }),
]);

export type AgentHostExecuteToolResponse = z.infer<
  typeof agentHostExecuteToolResponseSchema
>;

export function parseAgentHostExecuteToolRequest(
  value: unknown,
): AgentHostExecuteToolRequest {
  return agentHostExecuteToolRequestSchema.parse(value);
}

export function parseAgentHostExecuteToolResponse(
  value: unknown,
): AgentHostExecuteToolResponse {
  return agentHostExecuteToolResponseSchema.parse(value);
}

// agentHost.resumeApprovedTool ---------------------------------------------
//
// Desktop streamed turns park on gated capability tools by projecting a
// display-safe approval to Convex and retaining the full tool input inside the
// agent-host process. After the renderer resolves the Convex approval, it calls
// this method with only the non-sensitive correlation ids; the agent-host
// verifies the approval state before executing the stored call with an
// in-process capability grant.

export const agentHostResumeApprovedToolRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  toolCallId: z.string().min(1).max(256),
  approvalId: z.string().min(1).max(128),
});

export type AgentHostResumeApprovedToolRequest = z.infer<
  typeof agentHostResumeApprovedToolRequestSchema
>;

export const agentHostResumeApprovedToolResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      envelope: z.unknown(),
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostResumeApprovedToolResponse = z.infer<
  typeof agentHostResumeApprovedToolResponseSchema
>;

export function parseAgentHostResumeApprovedToolRequest(
  value: unknown,
): AgentHostResumeApprovedToolRequest {
  return agentHostResumeApprovedToolRequestSchema.parse(value);
}

export function parseAgentHostResumeApprovedToolResponse(
  value: unknown,
): AgentHostResumeApprovedToolResponse {
  return agentHostResumeApprovedToolResponseSchema.parse(value);
}

// agentHost.readVfs ---------------------------------------------------------

export const agentHostReadVfsRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  vfsPath: vfsPathSchema,
  range: z
    .object({
      offsetBytes: z.number().int().nonnegative(),
      byteLength: z.number().int().positive().max(MAX_VFS_READ_BYTES),
    })
    .optional(),
});

export type AgentHostReadVfsRequest = z.infer<
  typeof agentHostReadVfsRequestSchema
>;

export const agentHostReadVfsResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    kind: z.union([z.literal("text"), z.literal("base64")]),
    bytes: z.string().max(MAX_VFS_READ_BYTES),
    mediaType: z.string().max(256).optional(),
    byteSize: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostReadVfsResponse = z.infer<
  typeof agentHostReadVfsResponseSchema
>;

export function parseAgentHostReadVfsRequest(
  value: unknown,
): AgentHostReadVfsRequest {
  return agentHostReadVfsRequestSchema.parse(value);
}

export function parseAgentHostReadVfsResponse(
  value: unknown,
): AgentHostReadVfsResponse {
  return agentHostReadVfsResponseSchema.parse(value);
}

// agentHost.writeVfs --------------------------------------------------------
//
// Writes always require an `approvalGrantToken` (Phase 09 approval engine).
// The handler refuses writes without a token and emits an
// `interrupt_required` failure with the typed interrupt for the renderer.

export const agentHostWriteVfsRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  vfsPath: vfsPathSchema,
  kind: z.union([z.literal("text"), z.literal("base64")]),
  bytes: z.string().max(MAX_VFS_READ_BYTES),
  mediaType: z.string().max(256).optional(),
  approvalGrantToken: z.string().min(1).max(256),
});

export type AgentHostWriteVfsRequest = z.infer<
  typeof agentHostWriteVfsRequestSchema
>;

export const agentHostWriteVfsResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    vfsPath: z.string().min(1),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
    // Same convention as executeTool: when error.kind === "interrupt_required"
    // this holds the typed interrupt payload.
    interrupt: z.unknown().optional(),
  }),
]);

export type AgentHostWriteVfsResponse = z.infer<
  typeof agentHostWriteVfsResponseSchema
>;

export function parseAgentHostWriteVfsRequest(
  value: unknown,
): AgentHostWriteVfsRequest {
  return agentHostWriteVfsRequestSchema.parse(value);
}

export function parseAgentHostWriteVfsResponse(
  value: unknown,
): AgentHostWriteVfsResponse {
  return agentHostWriteVfsResponseSchema.parse(value);
}

// agentHost.createResultRef -------------------------------------------------

export const agentHostCreateResultRefRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  // PR-28 review MED-10 (sec): enumerate `kind` to short verb-first
  // snake_case so a renderer cannot stamp arbitrary kind strings (e.g.,
  // dispatching alternate code paths in downstream consumers that switch
  // on the field). Pattern mirrors `toolNameSchema`.
  kind: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
  mediaType: z.string().max(256).optional(),
  bytes: z.string().max(MAX_VFS_READ_BYTES),
  encoding: z.union([z.literal("text"), z.literal("base64")]),
  previewText: z.string().max(2048).optional(),
});

export type AgentHostCreateResultRefRequest = z.infer<
  typeof agentHostCreateResultRefRequestSchema
>;

export const agentHostCreateResultRefResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      refId: z.string().min(1),
      storage: z.literal("local_state"),
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostCreateResultRefResponse = z.infer<
  typeof agentHostCreateResultRefResponseSchema
>;

export function parseAgentHostCreateResultRefRequest(
  value: unknown,
): AgentHostCreateResultRefRequest {
  return agentHostCreateResultRefRequestSchema.parse(value);
}

export function parseAgentHostCreateResultRefResponse(
  value: unknown,
): AgentHostCreateResultRefResponse {
  return agentHostCreateResultRefResponseSchema.parse(value);
}

// agentHost.readResultRef ----------------------------------------------------

export const agentHostReadResultRefRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  refId: z.string().min(1).max(256),
});

export type AgentHostReadResultRefRequest = z.infer<
  typeof agentHostReadResultRefRequestSchema
>;

export const agentHostReadResultRefResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    bytesBase64: z.string().max(Math.ceil((MAX_VFS_READ_BYTES * 4) / 3) + 4),
    mediaType: z.string().max(256).optional(),
    byteSize: z.number().int().nonnegative().max(MAX_VFS_READ_BYTES),
  }),
  z.object({
    ok: z.literal(false),
    error: ipcErrorSchema,
  }),
]);

export type AgentHostReadResultRefResponse = z.infer<
  typeof agentHostReadResultRefResponseSchema
>;

export function parseAgentHostReadResultRefRequest(
  value: unknown,
): AgentHostReadResultRefRequest {
  return agentHostReadResultRefRequestSchema.parse(value);
}

export function parseAgentHostReadResultRefResponse(
  value: unknown,
): AgentHostReadResultRefResponse {
  return agentHostReadResultRefResponseSchema.parse(value);
}

// agentHost.promoteResultRef ------------------------------------------------

export const agentHostPromoteResultRefRequestSchema = z.object({
  agentRunId: agentRunIdSchema,
  refId: z.string().min(1),
  target: resultRefStorageSchema,
});

export type AgentHostPromoteResultRefRequest = z.infer<
  typeof agentHostPromoteResultRefRequestSchema
>;

export const agentHostPromoteResultRefResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      refId: z.string().min(1),
      storage: resultRefStorageSchema,
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostPromoteResultRefResponse = z.infer<
  typeof agentHostPromoteResultRefResponseSchema
>;

export function parseAgentHostPromoteResultRefRequest(
  value: unknown,
): AgentHostPromoteResultRefRequest {
  return agentHostPromoteResultRefRequestSchema.parse(value);
}

export function parseAgentHostPromoteResultRefResponse(
  value: unknown,
): AgentHostPromoteResultRefResponse {
  return agentHostPromoteResultRefResponseSchema.parse(value);
}

// agentHost.flushProjection -------------------------------------------------

export const agentHostFlushProjectionRequestSchema = z.object({
  maxBatch: z.number().int().positive().max(1000).optional(),
});

export type AgentHostFlushProjectionRequest = z.infer<
  typeof agentHostFlushProjectionRequestSchema
>;

export const agentHostFlushProjectionResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      flushed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      retryAfterMs: z.number().int().nonnegative().optional(),
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostFlushProjectionResponse = z.infer<
  typeof agentHostFlushProjectionResponseSchema
>;

export function parseAgentHostFlushProjectionRequest(
  value: unknown,
): AgentHostFlushProjectionRequest {
  return agentHostFlushProjectionRequestSchema.parse(value);
}

export function parseAgentHostFlushProjectionResponse(
  value: unknown,
): AgentHostFlushProjectionResponse {
  return agentHostFlushProjectionResponseSchema.parse(value);
}

// localMessages.listByConversation ------------------------------------------
//
// P1 (message-persistence rebuild). The renderer asks the agent-host for the
// finalized transcript of a conversation; the agent-host reads its local SQLite
// `LocalMessageStore.listByConversation` and returns the rows. The renderer
// overlays the in-memory live stream for the part currently streaming (contract
// §3); finalized history comes from this IPC.
//
// Boundary note: `capability-protocol` has `allowed: []` (dependency-cruiser),
// so the message-row shape is mirrored here locally rather than imported from
// `@revsmith/agent-harness` (`LocalMessageRowSchema`). The agent-host re-derives
// these rows from the harness store, which is the harness schema's owner. Keep
// the two shapes in sync.

export const agentHostListLocalMessagesRequestSchema = z.object({
  conversationId: z.string().min(1).max(256),
});

export type AgentHostListLocalMessagesRequest = z.infer<
  typeof agentHostListLocalMessagesRequestSchema
>;

// `uiParts` is the sanitized AI SDK `UIMessage.parts` array — opaque/open at the
// IPC boundary (the AI SDK part union is provider-extensible; the renderer's
// agent-ui timeline narrows per-part). We validate it as an array of unknown.
export const localMessageRowSchema = z.object({
  messageId: z.string().min(1),
  conversationId: z.string().min(1),
  orgId: z.string().min(1),
  employeeId: z.string().nullable(),
  taskId: z.string().nullable(),
  agentRunId: z.string().nullable(),
  role: z.enum(["system", "user", "assistant"]),
  kind: z.string().min(1),
  channel: z.string().min(1),
  content: z.string(),
  uiParts: z.array(z.unknown()),
  requestId: z.string().nullable(),
  externalMessageId: z.string().nullable(),
  commitSeq: z.number().int().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type LocalMessageRowDto = z.infer<typeof localMessageRowSchema>;

export const agentHostListLocalMessagesResponseSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      messages: z.array(localMessageRowSchema),
    }),
    z.object({
      ok: z.literal(false),
      error: ipcErrorSchema,
    }),
  ],
);

export type AgentHostListLocalMessagesResponse = z.infer<
  typeof agentHostListLocalMessagesResponseSchema
>;

export function parseAgentHostListLocalMessagesRequest(
  value: unknown,
): AgentHostListLocalMessagesRequest {
  return agentHostListLocalMessagesRequestSchema.parse(value);
}

export function parseAgentHostListLocalMessagesResponse(
  value: unknown,
): AgentHostListLocalMessagesResponse {
  return agentHostListLocalMessagesResponseSchema.parse(value);
}
