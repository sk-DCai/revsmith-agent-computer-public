import { stripSecrets } from "@revsmith/shared/memory-text";
import type { ToolResultEvidenceSummary } from "@revsmith/agent-harness/convex-runtime";
import { err, ok, type Result } from "../shared/result.js";

const TITLE_MAX_LENGTH = 240;
const TEXT_MAX_LENGTH = 6000;
const ANCHOR_MAX_LENGTH = 512;
const INPUT_ANCHOR_TEXT_MAX_LENGTH = 1200;
const TOOL_INPUT_STRING_LIMIT = 24;
const TOOL_RESULT_REF_LIMIT = 8;
const EVIDENCE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const DEFAULT_EVIDENCE_TTL_MS = EVIDENCE_TTL_MS;

export type EvidenceKind =
  | "message"
  | "tool_trace"
  | "file_event"
  | "artifact"
  | "command_run"
  | "saas_object";

export type EvidenceCurationStatus = "uncurated" | "promoted" | "ignored";

export type EvidenceEntityTypeHint =
  | "customer"
  | "person"
  | "deal"
  | "product"
  | "campaign"
  | "document"
  | "channel"
  | "app"
  | "concept"
  | "file";

export type EvidenceSourceRefKind =
  | "message"
  | "tool_call"
  | "result_ref"
  | "artifact"
  | "file_event"
  | "command_run"
  | "saas_object"
  | "part";

export interface EvidenceEntityMentionInput {
  readonly text: string;
  readonly typeHint?: EvidenceEntityTypeHint;
}

export interface EvidenceSourceRefInput {
  readonly kind: EvidenceSourceRefKind;
  readonly id: string;
  readonly partId?: string;
}

export interface EvidenceCaptureInput {
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly workspaceId?: string;
  readonly channel?: string;
  readonly kind: EvidenceKind;
  readonly title: string;
  readonly text: string;
  readonly entityMentions?: readonly EvidenceEntityMentionInput[];
  readonly paths?: readonly string[];
  readonly apps?: readonly string[];
  readonly externalIds?: readonly string[];
  readonly sourceRefs: readonly EvidenceSourceRefInput[];
  readonly sourceKey: string;
  readonly createdAt?: number;
  readonly expiresAt: number;
  readonly curationStatus?: EvidenceCurationStatus;
}

export interface EvidenceCaptureError {
  readonly kind: "evidence_failed";
  readonly message: string;
  readonly cause?: unknown;
}

export interface EvidenceCapturePort {
  upsert(
    input: EvidenceCaptureInput,
  ): Promise<Result<void, EvidenceCaptureError>>;
}

export interface ProjectUserMessageEvidenceInput {
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly messageId: string;
  readonly prompt: string;
  readonly hasAttachments: boolean;
  readonly createdAt: number;
}

export interface EvidenceToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
}

export type EvidenceToolCallFinishEvent = {
  readonly stepNumber?: number;
  readonly toolCall: EvidenceToolCall;
  readonly durationMs?: number;
  readonly partId?: string;
} & (
  | {
      readonly success: true;
      readonly output: unknown;
      readonly error?: never;
    }
  | {
      readonly success: false;
      readonly output?: never;
      readonly error: unknown;
    }
);

export interface ProjectToolEvidenceInput {
  readonly employeeId: string;
  readonly conversationId: string;
  readonly taskId?: string;
  readonly agentRunId: string;
  readonly event: EvidenceToolCallFinishEvent;
  readonly summary?: ToolResultEvidenceSummary | null;
  readonly createdAt: number;
}

export function projectUserMessageEvidence(
  input: ProjectUserMessageEvidenceInput,
): EvidenceCaptureInput {
  const prompt = input.prompt.trim();
  const promptAnchor =
    prompt.length > 0
      ? prompt
      : input.hasAttachments
        ? "attachment-only user message"
        : "empty user message";
  const compactPrompt = boundedText(promptAnchor, TEXT_MAX_LENGTH);
  const titleAnchor = firstLine(promptAnchor);
  return compactEvidenceInput({
    employeeId: input.employeeId,
    conversationId: input.conversationId,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    kind: "message",
    title: boundedText(`User message: ${titleAnchor}`, TITLE_MAX_LENGTH),
    text: boundedText(`User said: ${compactPrompt}`, TEXT_MAX_LENGTH),
    sourceRefs: [{ kind: "message", id: input.messageId }],
    sourceKey: `message:${input.messageId}`,
    createdAt: input.createdAt,
    expiresAt: input.createdAt + EVIDENCE_TTL_MS,
    curationStatus: "uncurated",
  });
}

export function projectToolFinishEvidence(
  input: ProjectToolEvidenceInput,
): EvidenceCaptureInput | null {
  const event = input.event;
  if (!event.success) return null;

  const toolCall = event.toolCall;
  const inputAnchors = summarizeToolInputAnchors(toolCall.input);
  const resultRefIds = extractResultRefIds(event.output);
  const sourceRefs: EvidenceSourceRefInput[] = [
    {
      kind: "tool_call",
      id: toolCall.toolCallId,
      ...(event.partId !== undefined ? { partId: event.partId } : {}),
    },
  ];
  for (const resultRefId of resultRefIds) {
    sourceRefs.push({
      kind: "result_ref",
      id: resultRefId,
      ...(event.partId !== undefined ? { partId: event.partId } : {}),
    });
  }

  const summary = input.summary ?? null;
  const title = summary?.title ?? `Tool ${toolCall.toolName} succeeded`;
  const text =
    summary?.text ??
    (inputAnchors.text.length > 0
      ? `Tool ${toolCall.toolName} succeeded. Input anchors: ${inputAnchors.text}`
      : `Tool ${toolCall.toolName} succeeded.`);
  const paths =
    summary?.paths !== undefined
      ? summary.paths
      : inputAnchors.paths.length > 0
        ? inputAnchors.paths
        : undefined;
  const externalIds = dedupe(summary?.externalIds ?? []);

  return compactEvidenceInput({
    employeeId: input.employeeId,
    conversationId: input.conversationId,
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    kind: summary?.kind ?? "tool_trace",
    title,
    text,
    ...(summary?.entityMentions !== undefined
      ? { entityMentions: summary.entityMentions }
      : {}),
    ...(paths !== undefined ? { paths } : {}),
    ...(summary?.apps !== undefined ? { apps: summary.apps } : {}),
    ...(externalIds.length > 0 ? { externalIds } : {}),
    sourceRefs,
    sourceKey: `tool_call:${input.agentRunId}:${toolCall.toolCallId}`,
    createdAt: input.createdAt,
    expiresAt: input.createdAt + EVIDENCE_TTL_MS,
    curationStatus: "uncurated",
  });
}

export function compactEvidenceInput(
  input: EvidenceCaptureInput,
): EvidenceCaptureInput {
  return {
    employeeId: sanitizeRequired(input.employeeId, ANCHOR_MAX_LENGTH),
    conversationId: sanitizeRequired(input.conversationId, ANCHOR_MAX_LENGTH),
    ...(input.taskId !== undefined
      ? { taskId: sanitizeRequired(input.taskId, ANCHOR_MAX_LENGTH) }
      : {}),
    ...(input.workspaceId !== undefined
      ? { workspaceId: sanitizeRequired(input.workspaceId, ANCHOR_MAX_LENGTH) }
      : {}),
    ...(input.channel !== undefined
      ? { channel: sanitizeRequired(input.channel, ANCHOR_MAX_LENGTH) }
      : {}),
    kind: input.kind,
    title: sanitizeRequired(input.title, TITLE_MAX_LENGTH),
    text: sanitizeRequired(input.text, TEXT_MAX_LENGTH),
    ...(input.entityMentions !== undefined
      ? {
          entityMentions: input.entityMentions
            .map((mention) => ({
              text: sanitizeOptional(mention.text, ANCHOR_MAX_LENGTH),
              ...(mention.typeHint !== undefined
                ? { typeHint: mention.typeHint }
                : {}),
            }))
            .filter(
              (
                mention,
              ): mention is {
                readonly text: string;
                readonly typeHint?: EvidenceEntityTypeHint;
              } => mention.text !== null,
            ),
        }
      : {}),
    ...(input.paths !== undefined
      ? { paths: sanitizeStringList(input.paths, ANCHOR_MAX_LENGTH) }
      : {}),
    ...(input.apps !== undefined
      ? { apps: sanitizeStringList(input.apps, ANCHOR_MAX_LENGTH) }
      : {}),
    ...(input.externalIds !== undefined
      ? {
          externalIds: sanitizeStringList(input.externalIds, ANCHOR_MAX_LENGTH),
        }
      : {}),
    sourceRefs: input.sourceRefs.map((sourceRef) => ({
      kind: sourceRef.kind,
      id: sanitizeRequired(sourceRef.id, ANCHOR_MAX_LENGTH),
      ...(sourceRef.partId !== undefined
        ? { partId: sanitizeRequired(sourceRef.partId, ANCHOR_MAX_LENGTH) }
        : {}),
    })),
    sourceKey: sanitizeRequired(input.sourceKey, ANCHOR_MAX_LENGTH).replace(
      /\s+/g,
      " ",
    ),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    expiresAt: input.expiresAt,
    ...(input.curationStatus !== undefined
      ? { curationStatus: input.curationStatus }
      : {}),
  };
}

export function evidenceInputToMutationArgs(
  input: EvidenceCaptureInput,
): Record<string, unknown> {
  const compact = compactEvidenceInput(input);
  const args: Record<string, unknown> = {
    employeeId: compact.employeeId,
    conversationId: compact.conversationId,
    kind: compact.kind,
    title: compact.title,
    text: compact.text,
    sourceRefs: compact.sourceRefs,
    sourceKey: compact.sourceKey,
    expiresAt: compact.expiresAt,
  };
  if (compact.taskId !== undefined) args.taskId = compact.taskId;
  if (compact.workspaceId !== undefined) args.workspaceId = compact.workspaceId;
  if (compact.channel !== undefined) args.channel = compact.channel;
  if (compact.entityMentions !== undefined) {
    args.entityMentions = compact.entityMentions;
  }
  if (compact.paths !== undefined) args.paths = compact.paths;
  if (compact.apps !== undefined) args.apps = compact.apps;
  if (compact.externalIds !== undefined) {
    args.externalIds = compact.externalIds;
  }
  if (compact.createdAt !== undefined) args.createdAt = compact.createdAt;
  if (compact.curationStatus !== undefined) {
    args.curationStatus = compact.curationStatus;
  }
  return args;
}

export function evidenceCaptureFailure(
  message: string,
  cause?: unknown,
): Result<void, EvidenceCaptureError> {
  return err({
    kind: "evidence_failed",
    message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

export function evidenceCaptureSuccess(): Result<void, EvidenceCaptureError> {
  return ok(undefined);
}

function summarizeToolInputAnchors(input: unknown): {
  readonly text: string;
  readonly paths: readonly string[];
} {
  const strings = extractInputStrings(input);
  const paths = strings.filter(isPathLike);
  const fallback = strings.slice(0, 8).join(", ");
  return {
    text:
      fallback.length > 0
        ? boundedText(fallback, INPUT_ANCHOR_TEXT_MAX_LENGTH)
        : "",
    paths: dedupe(paths).slice(0, TOOL_INPUT_STRING_LIMIT),
  };
}

function extractInputStrings(input: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<unknown>();
  collectInputStrings(input, out, seen, undefined);
  return dedupe(out.map((value) => boundedText(value, ANCHOR_MAX_LENGTH))).slice(
    0,
    TOOL_INPUT_STRING_LIMIT,
  );
}

function collectInputStrings(
  value: unknown,
  out: string[],
  seen: Set<unknown>,
  parentKey: string | undefined,
): void {
  if (out.length >= TOOL_INPUT_STRING_LIMIT) return;
  if (typeof value === "string") {
    if (parentKey === undefined || looksLikeAnchorKey(parentKey)) {
      const sanitized = sanitizeOptional(value, ANCHOR_MAX_LENGTH);
      if (sanitized !== null) out.push(sanitized);
    }
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectInputStrings(item, out, seen, parentKey);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    collectInputStrings(child, out, seen, key);
  }
}

function extractResultRefIds(output: unknown): string[] {
  const out: string[] = [];
  collectResultRefIds(output, out, new Set<unknown>());
  return dedupe(out).slice(0, TOOL_RESULT_REF_LIMIT);
}

function collectResultRefIds(
  value: unknown,
  out: string[],
  seen: Set<unknown>,
): void {
  if (out.length >= TOOL_RESULT_REF_LIMIT) return;
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const child of value) collectResultRefIds(child, out, seen);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string" && isResultRefKey(key)) {
      const sanitized = sanitizeOptional(child, ANCHOR_MAX_LENGTH);
      if (sanitized !== null) out.push(sanitized);
      continue;
    }
    if (Array.isArray(child) && isResultRefKey(key)) {
      for (const item of child) {
        if (typeof item !== "string") continue;
        const sanitized = sanitizeOptional(item, ANCHOR_MAX_LENGTH);
        if (sanitized !== null) out.push(sanitized);
      }
      continue;
    }
    collectResultRefIds(child, out, seen);
  }
}

function isResultRefKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    normalized === "resultrefid" ||
    normalized === "resultrefids" ||
    normalized === "result_ref_id" ||
    normalized === "result_ref_ids" ||
    normalized === "refid" ||
    normalized === "refids"
  );
}

function looksLikeAnchorKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    normalized.includes("path") ||
    normalized.includes("file") ||
    normalized.includes("name") ||
    normalized.includes("title") ||
    normalized.includes("query") ||
    normalized.includes("id")
  );
}

function isPathLike(value: string): boolean {
  return (
    value.includes("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:[\\/]/.test(value)
  );
}

function sanitizeStringList(
  values: readonly string[],
  maxLength: number,
): string[] {
  return dedupe(
    values
      .map((value) => sanitizeOptional(value, maxLength))
      .filter((value): value is string => value !== null),
  );
}

function sanitizeRequired(value: string, maxLength: number): string {
  return sanitizeOptional(value, maxLength) ?? "unknown";
}

function sanitizeOptional(value: string, maxLength: number): string | null {
  const sanitized = stripSecrets(value).trim();
  if (sanitized.length === 0) return null;
  return truncate(sanitized, maxLength);
}

function boundedText(value: string, maxLength: number): string {
  return sanitizeRequired(value, maxLength);
}

function firstLine(value: string): string {
  const line = value.split(/\r?\n/, 1)[0] ?? value;
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function dedupe(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}
