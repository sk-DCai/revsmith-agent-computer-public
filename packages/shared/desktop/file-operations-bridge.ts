import { z } from "zod";
import { localStorageUriSchema } from "../storage/uri";

export const bridgeFilePathSchema = z.union([
  localStorageUriSchema,
  z.string().min(1)
    .refine((path) => !path.startsWith("/") && !path.startsWith("\\"), {
      message: "Bridge file paths must not be absolute",
    })
    .refine((path) => !/^[A-Za-z]:/.test(path), {
      message: "Bridge file paths must not use Windows drive prefixes",
    })
    .refine((path) => !path.split(/[\\/]+/).includes(".."), {
      message: "Bridge file paths must not contain traversal segments",
    }),
]);

export const bridgeFileReadParamsSchema = z.object({
  path: bridgeFilePathSchema,
  offsetBytes: z.number().int().nonnegative().optional(),
  maxBytes: z.number().int().positive().optional(),
});

export const bridgeFileWriteParamsSchema = z.object({
  path: bridgeFilePathSchema,
  contentBase64: z.string(),
  createParents: z.boolean().optional(),
  expectedSha256: z.string().optional(),
  localFileId: z.string().min(1).optional(),
});

export const bridgeFileEditParamsSchema = z.object({
  path: bridgeFilePathSchema,
  oldText: z.string(),
  newText: z.string(),
  expectedSha256: z.string().optional(),
});

export const bridgeFileStatParamsSchema = z.object({
  path: bridgeFilePathSchema,
});

export const bridgeFileListParamsSchema = z.object({
  path: bridgeFilePathSchema,
  recursive: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
});

export const bridgeFileSearchParamsSchema = z.object({
  path: bridgeFilePathSchema,
  pattern: z.string().min(1),
  glob: z.string().optional(),
  caseSensitive: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
});

export const bridgeFileRemoveParamsSchema = z.object({
  path: bridgeFilePathSchema,
  recursive: z.boolean().optional(),
});

export const bridgeFileMkdirParamsSchema = z.object({
  path: bridgeFilePathSchema,
  recursive: z.boolean().optional(),
});

export const bridgeFileMoveParamsSchema = z.object({
  from: bridgeFilePathSchema,
  to: bridgeFilePathSchema,
  overwrite: z.boolean().optional(),
});

export type BridgeFilePath = z.infer<typeof bridgeFilePathSchema>;
export type BridgeFileReadParams = z.infer<typeof bridgeFileReadParamsSchema>;
export type BridgeFileWriteParams = z.infer<typeof bridgeFileWriteParamsSchema>;
export type BridgeFileEditParams = z.infer<typeof bridgeFileEditParamsSchema>;
export type BridgeFileStatParams = z.infer<typeof bridgeFileStatParamsSchema>;
export type BridgeFileListParams = z.infer<typeof bridgeFileListParamsSchema>;
export type BridgeFileSearchParams = z.infer<typeof bridgeFileSearchParamsSchema>;
export type BridgeFileRemoveParams = z.infer<typeof bridgeFileRemoveParamsSchema>;
export type BridgeFileMkdirParams = z.infer<typeof bridgeFileMkdirParamsSchema>;
export type BridgeFileMoveParams = z.infer<typeof bridgeFileMoveParamsSchema>;
