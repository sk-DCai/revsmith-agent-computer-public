import { z } from "zod";
import { jsonValueSchema } from "./json";

export type JsonRpcId = string | number | null;

export const jsonRpcIdSchema = z.union([z.string(), z.number().int(), z.null()]);

export const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema,
  method: z.string().min(1).refine((method) => !method.startsWith("rpc."), {
    message: "Method names starting with rpc. are reserved by JSON-RPC 2.0",
  }),
  params: jsonValueSchema.optional(),
});

export const jsonRpcNotificationSchema = jsonRpcRequestSchema.omit({ id: true });

export const jsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string().min(1),
  data: jsonValueSchema.optional(),
});

export const jsonRpcSuccessResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema,
  result: jsonValueSchema,
});

export const jsonRpcErrorResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema,
  error: jsonRpcErrorSchema,
});

export const jsonRpcResponseSchema = z.union([
  jsonRpcSuccessResponseSchema,
  jsonRpcErrorResponseSchema,
]);

export const jsonRpcEnvelopeSchema = z.union([
  jsonRpcRequestSchema,
  jsonRpcNotificationSchema,
  jsonRpcResponseSchema,
]);

export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;
export type JsonRpcNotification = z.infer<typeof jsonRpcNotificationSchema>;
export type JsonRpcError = z.infer<typeof jsonRpcErrorSchema>;
export type JsonRpcSuccessResponse = z.infer<typeof jsonRpcSuccessResponseSchema>;
export type JsonRpcErrorResponse = z.infer<typeof jsonRpcErrorResponseSchema>;
export type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;
export type JsonRpcEnvelope = z.infer<typeof jsonRpcEnvelopeSchema>;

export const jsonRpcStandardErrorCodes = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export type SystemBridgeMethod =
  | "system.heartbeat"
  | "system.capabilities";

export type LocalFileBridgeMethod =
  | "local_file.read"
  | "local_file.write"
  | "local_file.edit"
  | "local_file.list"
  | "local_file.stat"
  | "local_file.search"
  | "local_file.delete"
  | "local_file.move"
  | "local_file.mkdir";

export type ArtifactBridgeMethod =
  | "artifact.preview"
  | "artifact.save";

export type BrowserBridgeMethod =
  | "browser.start"
  | "browser.navigate"
  | "browser.observe"
  | "browser.click"
  | "browser.type"
  | "browser.scroll"
  | "browser.extract"
  | "browser.upload"
  | "browser.download"
  | "browser.screenshot"
  | "browser.stop";

export type CuaBridgeMethod =
  | "cua.session_start"
  | "cua.observe_screen"
  | "cua.click"
  | "cua.type"
  | "cua.key"
  | "cua.scroll"
  | "cua.session_stop";

export type BridgeNotificationMethod =
  | "browser.progress"
  | "cua.frame"
  | "shell.stdout"
  | "tool.heartbeat";

export type BridgeMethod =
  | SystemBridgeMethod
  | LocalFileBridgeMethod
  | ArtifactBridgeMethod
  | BrowserBridgeMethod
  | CuaBridgeMethod
  | BridgeNotificationMethod;

export interface BridgeRequest<TParams = unknown> {
  jsonrpc: "2.0";
  id: Exclude<JsonRpcId, null>;
  method: BridgeMethod;
  params: TParams;
}

export interface BridgeNotification<TParams = unknown> {
  jsonrpc: "2.0";
  method: BridgeMethod;
  params?: TParams;
}

export interface BridgeSuccessResponse<TResult = unknown> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: TResult;
}

export interface BridgeErrorResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: JsonRpcError;
}
