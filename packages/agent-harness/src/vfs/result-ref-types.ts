// Result-ref metadata schemas and the ResultRefStore boundary.
//
// Per docs/contracts/result-ref-storage-contract.md, result refs carry
// metadata (storage kind, media type, byte size, preview, redaction status,
// provenance, promotion state) and their bodies live behind a backend-specific
// store. The Phase 04 in-memory store is for tests only - it records metadata
// + bytes in a Map and stamps a UUID refId. Phase 05 replaces it with a
// SQLite-backed store against the same `ResultRefStore` interface.
//
// NOTE: this schema is the result-ref *metadata* shape. The event-log payload
// `ResultRefCreatedPayloadSchema` (events/event-types.ts) is a different and
// smaller shape; the two are not the same and must not be conflated.

import { type Result, err, ok } from "neverthrow";
import { z } from "zod";
import type { HarnessError } from "../runtime/errors.js";
import type { AgentRunId } from "../runtime/run-config.js";

export const ResultRefStorageSchema = z.discriminatedUnion("kind", [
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

export type ResultRefStorage = z.infer<typeof ResultRefStorageSchema>;

export const ResultRefPreviewKindSchema = z.enum(["text", "binary", "struct"]);

export type ResultRefPreviewKind = z.infer<typeof ResultRefPreviewKindSchema>;

export const ResultRefRedactionStatusSchema = z.enum([
  "none",
  "partial",
  "full",
]);

export const ResultRefPromotionStateSchema = z.enum(["local_only", "promoted"]);

export type ResultRefPromotionState = z.infer<
  typeof ResultRefPromotionStateSchema
>;

const ResultRefProvenanceSchema = z.object({
  toolName: z.string().min(1).max(128).optional(),
  createdAt: z.string().datetime(),
});

export const ResultRefSchema = z.object({
  refId: z.string().min(1),
  storage: ResultRefStorageSchema,
  mediaType: z.string().max(128).optional(),
  byteSize: z.number().int().nonnegative().optional(),
  previewText: z.string().max(2048).optional(),
  previewKind: ResultRefPreviewKindSchema.default("text"),
  redactionStatus: ResultRefRedactionStatusSchema.default("none"),
  provenance: ResultRefProvenanceSchema,
  promotionState: ResultRefPromotionStateSchema.default("local_only"),
});

export type ResultRef = z.infer<typeof ResultRefSchema>;

export interface ResultRefCreateArgs {
  readonly kind: ResultRefStorage["kind"];
  readonly contentType?: string;
  readonly bytes: string | Uint8Array;
  readonly previewText?: string;
  readonly previewKind?: ResultRefPreviewKind;
  readonly agentRunId: AgentRunId;
  readonly toolName?: string;
}

export interface ResultRefReadOutput {
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
}

export interface ResultRefPreviewOutput {
  readonly previewText?: string;
  readonly previewKind: ResultRefPreviewKind;
}

/**
 * Metadata-only view of a result ref. Returns the ref's provenance and shape
 * WITHOUT reading the (potentially encrypted, potentially large) body bytes.
 *
 * Exists so a caller can perform per-run authorization (R-C5-1) — comparing
 * `agentRunId` against the requesting run — BEFORE deciding whether to read the
 * body. The body must never leave disk on a denied request, so this lookup is
 * deliberately body-free.
 */
export interface ResultRefMetadataOutput {
  readonly agentRunId: AgentRunId;
  readonly mediaType?: string;
  readonly byteSize?: number;
  readonly previewKind: ResultRefPreviewKind;
  readonly promotionState: ResultRefPromotionState;
}

export interface ResultRefStore {
  create(
    args: ResultRefCreateArgs,
  ): Promise<Result<{ refId: string }, HarnessError>>;
  /**
   * Metadata-only lookup. Returns the owning `agentRunId` and ref shape
   * without touching the body bytes — used for per-run authorization (R-C5-1)
   * before a `read()`. Returns `not_found` (matching `read()`) for an unknown
   * or tombstoned ref.
   */
  getMetadata(
    refId: string,
  ): Promise<Result<ResultRefMetadataOutput, HarnessError>>;
  read(
    refId: string,
  ): Promise<Result<ResultRefReadOutput, HarnessError>>;
  promote(
    refId: string,
    target: ResultRefStorage,
  ): Promise<
    Result<{ refId: string; storage: ResultRefStorage }, HarnessError>
  >;
  deleteLocalBody(refId: string): Promise<Result<void, HarnessError>>;
  preview(
    refId: string,
  ): Promise<Result<ResultRefPreviewOutput, HarnessError>>;
}

interface InMemoryRefRecord {
  readonly agentRunId: AgentRunId;
  readonly bytes: Uint8Array;
  readonly mediaType?: string;
  readonly previewText?: string;
  readonly previewKind: ResultRefPreviewKind;
  storage: ResultRefStorage;
  promotionState: ResultRefPromotionState;
}

function toBytes(value: string | Uint8Array): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  return new TextEncoder().encode(value);
}

function buildInitialStorage(
  kind: ResultRefStorage["kind"],
  refId: string,
): ResultRefStorage {
  switch (kind) {
    case "local_state":
      return {
        kind: "local_state",
        agentHostId: "in-memory",
        localRefId: refId,
      };
    case "convex_storage":
      return { kind: "convex_storage", storageId: refId };
    case "cloud_blob":
      return { kind: "cloud_blob", key: refId };
    case "desktop_file":
      return { kind: "desktop_file", grantId: refId, path: `/scratch/${refId}` };
  }
}

/**
 * In-memory ResultRefStore. For tests only - Phase 05 ships the SQLite-backed
 * impl against the same interface. Stores bytes + metadata in a Map; UUIDs the
 * refId via `crypto.randomUUID()`.
 */
export function createInMemoryResultRefStore(): ResultRefStore {
  const byId = new Map<string, InMemoryRefRecord>();

  return {
    async create(
      args: ResultRefCreateArgs,
    ): Promise<Result<{ refId: string }, HarnessError>> {
      const refId = crypto.randomUUID();
      const bytes = toBytes(args.bytes);
      const record: InMemoryRefRecord = {
        agentRunId: args.agentRunId,
        bytes,
        mediaType: args.contentType,
        previewText: args.previewText,
        previewKind: args.previewKind ?? "text",
        storage: buildInitialStorage(args.kind, refId),
        promotionState: "local_only",
      };
      byId.set(refId, record);
      return ok({ refId });
    },
    async getMetadata(
      refId: string,
    ): Promise<Result<ResultRefMetadataOutput, HarnessError>> {
      const record = byId.get(refId);
      if (record === undefined) {
        return err({
          kind: "tool_error",
          toolName: "result_ref_store",
          code: "not_found",
          message: `result ref not found: ${refId}`,
        });
      }
      return ok({
        agentRunId: record.agentRunId,
        ...(record.mediaType === undefined
          ? {}
          : { mediaType: record.mediaType }),
        byteSize: record.bytes.byteLength,
        previewKind: record.previewKind,
        promotionState: record.promotionState,
      });
    },
    async read(
      refId: string,
    ): Promise<Result<ResultRefReadOutput, HarnessError>> {
      const record = byId.get(refId);
      if (record === undefined) {
        return err({
          kind: "tool_error",
          toolName: "result_ref_store",
          code: "not_found",
          message: `result ref not found: ${refId}`,
        });
      }
      return ok({
        bytes: record.bytes,
        ...(record.mediaType === undefined
          ? {}
          : { mediaType: record.mediaType }),
      });
    },
    async promote(
      refId: string,
      target: ResultRefStorage,
    ): Promise<
      Result<{ refId: string; storage: ResultRefStorage }, HarnessError>
    > {
      const record = byId.get(refId);
      if (record === undefined) {
        return err({
          kind: "tool_error",
          toolName: "result_ref_store",
          code: "not_found",
          message: `result ref not found: ${refId}`,
        });
      }
      record.storage = target;
      record.promotionState = "promoted";
      return ok({ refId, storage: target });
    },
    async deleteLocalBody(refId: string): Promise<Result<void, HarnessError>> {
      byId.delete(refId);
      return ok(undefined);
    },
    async preview(
      refId: string,
    ): Promise<Result<ResultRefPreviewOutput, HarnessError>> {
      const record = byId.get(refId);
      if (record === undefined) {
        return err({
          kind: "tool_error",
          toolName: "result_ref_store",
          code: "not_found",
          message: `result ref not found: ${refId}`,
        });
      }
      return ok({
        ...(record.previewText === undefined
          ? {}
          : { previewText: record.previewText }),
        previewKind: record.previewKind,
      });
    },
  };
}
