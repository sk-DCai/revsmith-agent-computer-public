import { z } from "zod";

export type LocalStorageUri = `local://${string}/${string}/${string}`;
export type ConvexStorageUri = `convex://_storage/${string}`;
export type DaytonaStorageUri = `daytona://${string}`;
export type StorageUri = LocalStorageUri | ConvexStorageUri | DaytonaStorageUri;

export interface LocalStorageUriParts {
  nodeId: string;
  workspaceGrantId: string;
  fileId: string;
}

export interface DaytonaStorageUriParts {
  workspacePath: `/workspace/${string}`;
}

const opaqueIdSchema = z.string().min(1).regex(/^[^/\s?#]+$/);
const storageIdSchema = z.string().min(1).regex(/^[A-Za-z0-9_-]+$/);
const daytonaWorkspacePathSchema = z
  .string()
  .min(1)
  .refine((path): path is `/workspace/${string}` => path.startsWith("/workspace/"), {
    message: "Daytona storage paths must be under /workspace",
  })
  .refine((path) => !/[\u0000-\u001F]/.test(path), {
    message: "Daytona storage paths must not contain control characters",
  })
  .refine((path) => !path.includes("\\") && !path.includes("//"), {
    message: "Daytona storage paths must not contain backslashes or empty segments",
  })
  .refine((path) => path !== "/workspace/" && !path.endsWith("/"), {
    message: "Daytona storage paths must not end with an empty segment",
  })
  .refine((path) => !path.split("/").includes(".") && !path.split("/").includes(".."), {
    message: "Daytona storage paths must not contain traversal segments",
  });

export const localStorageUriSchema = z
  .string()
  .regex(/^local:\/\/([^/\s?#]+)\/([^/\s?#]+)\/([^/\s?#]+)$/)
  .transform((value) => value as LocalStorageUri);

export const convexStorageUriSchema = z
  .string()
  .regex(/^convex:\/\/_storage\/([A-Za-z0-9_-]+)$/)
  .transform((value) => value as ConvexStorageUri);

export const daytonaStorageUriSchema = z
  .string()
  .regex(/^daytona:\/\/(\/workspace\/[A-Za-z0-9_.@+=,-]+(?:\/[A-Za-z0-9_.@+=,-]+)*)$/)
  .refine((value) =>
    daytonaWorkspacePathSchema.safeParse(value.slice("daytona://".length)).success,
  )
  .transform((value) => value as DaytonaStorageUri);

export const storageUriSchema = z.union([
  localStorageUriSchema,
  convexStorageUriSchema,
  daytonaStorageUriSchema,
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

export function isDaytonaStorageUri(value: string): value is DaytonaStorageUri {
  return daytonaStorageUriSchema.safeParse(value).success;
}

export function createDaytonaStorageUri(
  workspacePath: `/workspace/${string}`,
): DaytonaStorageUri {
  daytonaWorkspacePathSchema.parse(workspacePath);
  return `daytona://${workspacePath}`;
}

export function parseDaytonaStorageUri(uri: string): DaytonaStorageUriParts {
  if (!isDaytonaStorageUri(uri)) {
    throw new Error("Invalid Daytona storage URI");
  }
  const workspacePath = uri.slice("daytona://".length);
  return { workspacePath: workspacePath as `/workspace/${string}` };
}
