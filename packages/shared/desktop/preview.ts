import { z } from "zod";
import { storageUriSchema } from "../storage/uri";
import { jsonValueSchema } from "./json";

export const previewDescriptorKindValues = [
  "file",
  "browser",
  "artifact",
  "markdown",
  "code",
  "diff",
] as const;

export const previewDescriptorStatusValues = [
  "pending",
  "ready",
  "stale",
  "failed",
  "closed",
] as const;

export const previewDescriptorKindSchema = z.enum(previewDescriptorKindValues);
export const previewDescriptorStatusSchema = z.enum(previewDescriptorStatusValues);

const previewDescriptorBaseSchema = z.object({
  previewId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  status: previewDescriptorStatusSchema.optional(),
  title: z.string().min(1).optional(),
  bounds: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
  }).optional(),
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }).optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export const filePreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("file"),
  uri: storageUriSchema,
  mimeType: z.string().min(1),
  size: z.number().int().nonnegative(),
});

export const browserPreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("browser"),
  sessionId: z.string().min(1),
  lastUrl: z.string().url(),
  screenshotId: z.string().min(1).optional(),
});

export const artifactPreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("artifact"),
  artifactId: z.string().min(1),
  artifactKind: z.string().min(1),
  identifier: z.string().min(1),
});

export const markdownPreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("markdown"),
  content: z.string(),
});

export const codePreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("code"),
  language: z.string().min(1),
  content: z.string(),
});

export const diffPreviewDescriptorSchema = previewDescriptorBaseSchema.extend({
  kind: z.literal("diff"),
  before: z.string(),
  after: z.string(),
});

export const previewDescriptorSchema = z.discriminatedUnion("kind", [
  filePreviewDescriptorSchema,
  browserPreviewDescriptorSchema,
  artifactPreviewDescriptorSchema,
  markdownPreviewDescriptorSchema,
  codePreviewDescriptorSchema,
  diffPreviewDescriptorSchema,
]);

export type PreviewDescriptorKind = z.infer<typeof previewDescriptorKindSchema>;
export type PreviewDescriptorStatus = z.infer<typeof previewDescriptorStatusSchema>;
export type PreviewDescriptor = z.infer<typeof previewDescriptorSchema>;
