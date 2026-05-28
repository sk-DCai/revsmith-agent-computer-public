// Runtime-neutral user content assembler.
//
// Translates the typed `messages.attachments[]` rows into AI SDK `UserContent`
// parts that any DurableAgent-compatible runtime can pass to a model. Two-mode
// dispatch:
//
//   1. Capable model → emit native `image` / `file` parts with a `URL`
//      (signed-URL passthrough; AI SDK accepts `image: URL` and
//      `data: URL` for the file part — confirmed against ai@6.0.188
//      `@ai-sdk/provider-utils` `ImagePart` / `FilePart` declarations).
//
//   2. Non-capable model → emit metadata text only. We do not mirror bytes
//      into a cloud execution workspace; the storage source remains owned by
//      the runtime wrapper (Convex storage in cloud, SQLite/local in desktop).
//
// Originally lived at apps/web/src/workflows/_lib/attachmentParts.ts; moved
// into packages/agent-core/src/turn-loop/ for the shared turn loop. The
// behavior is unchanged.

import type { FilePart, ImagePart, TextPart } from "ai";

import {
  attachmentSupportedNatively,
  classifyMime,
  getModelCapabilities,
} from "../model-routing/model-capabilities.js";

export interface InboundAttachment {
  readonly fileId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly hash: string;
  readonly signedUrl: string;
  readonly inboxPath?: string;
}

export interface AssembleUserContentCtx {
  readonly orgId: string;
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
}

export interface AssembleUserContentInput {
  readonly text: string;
  readonly attachments: readonly InboundAttachment[];
  readonly modelId: string;
  readonly ctx: AssembleUserContentCtx;
  readonly messageId: string;
}

export type AssembledPart = TextPart | ImagePart | FilePart;

function describeKind(mime: string): string {
  const kind = classifyMime(mime);
  switch (kind) {
    case "image":
      return "image";
    case "audio":
      return "audio file";
    case "file":
      return "file";
    case "other":
      return "file";
  }
}

function buildNativePart(att: InboundAttachment): ImagePart | FilePart {
  const url = new URL(att.signedUrl);
  if (classifyMime(att.mimeType) === "image") {
    return {
      type: "image",
      image: url,
      mediaType: att.mimeType,
    };
  }
  return {
    type: "file",
    data: url,
    mediaType: att.mimeType,
    filename: att.filename,
  };
}

export async function assembleUserContent(
  input: AssembleUserContentInput,
): Promise<AssembledPart[]> {
  const caps = getModelCapabilities(input.modelId);
  const parts: AssembledPart[] = [];

  if (input.text.length > 0) {
    parts.push({ type: "text", text: input.text });
  }

  for (const att of input.attachments) {
    if (attachmentSupportedNatively(att.mimeType, caps)) {
      parts.push(buildNativePart(att));
      continue;
    }

    parts.push({
      type: "text",
      text: `A ${describeKind(att.mimeType)} is attached: ${att.filename} (fileId: ${att.fileId}).`,
    });
  }

  return parts;
}
