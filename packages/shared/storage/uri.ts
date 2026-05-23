import { z } from "zod";

export type LocalStorageUri = `local://${string}/${string}/${string}`;
export type ConvexStorageUri = `convex://_storage/${string}`;
export type StorageUri = LocalStorageUri | ConvexStorageUri;

export interface LocalStorageUriParts {
  nodeId: string;
  workspaceGrantId: string;
  fileId: string;
}

const opaqueIdSchema = z.string().min(1).regex(/^[^/\s?#]+$/);
const storageIdSchema = z.string().min(1).regex(/^[A-Za-z0-9_-]+$/);

export const localStorageUriSchema = z
  .string()
  .regex(/^local:\/\/([^/\s?#]+)\/([^/\s?#]+)\/([^/\s?#]+)$/)
  .transform((value) => value as LocalStorageUri);

export const convexStorageUriSchema = z
  .string()
  .regex(/^convex:\/\/_storage\/([A-Za-z0-9_-]+)$/)
  .transform((value) => value as ConvexStorageUri);

export const storageUriSchema = z.union([
  localStorageUriSchema,
  convexStorageUriSchema,
]);

export function createLocalStorageUri(parts: LocalStorageUriParts): LocalStorageUri {
  opaqueIdSchema.parse(parts.nodeId);
  opaqueIdSchema.parse(parts.workspaceGrantId);
  opaqueIdSchema.parse(parts.fileId);
  return `local://${parts.nodeId}/${parts.workspaceGrantId}/${parts.fileId}`;
}

export function parseLocalStorageUri(uri: string): LocalStorageUriParts {
  const match = /^local:\/\/([^/\s?#]+)\/([^/\s?#]+)\/([^/\s?#]+)$/.exec(uri);
  if (!match) {
    throw new Error("Invalid local storage URI");
  }

  const nodeId = match[1];
  const workspaceGrantId = match[2];
  const fileId = match[3];
  if (!nodeId || !workspaceGrantId || !fileId) {
    throw new Error("Invalid local storage URI");
  }

  return { nodeId, workspaceGrantId, fileId };
}

export function isLocalStorageUri(value: string): value is LocalStorageUri {
  return localStorageUriSchema.safeParse(value).success;
}

export function createConvexStorageUri(storageId: string): ConvexStorageUri {
  storageIdSchema.parse(storageId);
  return `convex://_storage/${storageId}`;
}

export function parseConvexStorageUri(uri: string): { storageId: string } {
  const match = /^convex:\/\/_storage\/([A-Za-z0-9_-]+)$/.exec(uri);
  if (!match?.[1]) {
    throw new Error("Invalid Convex storage URI");
  }
  return { storageId: match[1] };
}

export function isConvexStorageUri(value: string): value is ConvexStorageUri {
  return convexStorageUriSchema.safeParse(value).success;
}
