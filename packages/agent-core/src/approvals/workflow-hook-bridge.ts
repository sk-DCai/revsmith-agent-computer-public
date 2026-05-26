// Phase 09 — workflow hook bridge.
//
// Bridges the vendor-agnostic `WorkflowHookPort` to the agent-harness
// hook payload schemas.
//
// IMPORTANT: `defineHarnessHook`'s `payloadSchema` is the schema that
// `resumeHarnessHook` validates against — i.e. the RESUME payload, not
// the CREATE payload. Phase 04 hooks tests confirm this. Phase 09 has
// one canonical resume shape (`InterruptResumePayloadSchema`) so every
// HookKind shares the same hook def schema for resume; create-time
// validation uses the per-kind create schemas locally inside `create()`.

import {
  buildInterruptCreatedPayload,
  defineHarnessHook,
  HookKindSchema,
  type HarnessHookDef,
  type HookKind,
  type InterruptCreatedPayload,
} from "@revsmith/agent-harness";
import { z } from "zod";
import { err, ok, type Result } from "../memory/write/result.js";
import {
  ApprovalInterruptPayloadSchema,
  ConnectionRequiredInterruptPayloadSchema,
  DesktopRequiredInterruptPayloadSchema,
  ExternalEventInterruptPayloadSchema,
  InterruptResumePayloadSchema,
  type InterruptResumePayload,
  UserInputInterruptPayloadSchema,
} from "./interrupt-payload.js";
import type { WorkflowHookPort } from "./workflow-hook-port.js";

const CREATE_PAYLOAD_SCHEMAS: Readonly<Record<HookKind, z.ZodTypeAny>> = {
  approval: ApprovalInterruptPayloadSchema,
  user_input: UserInputInterruptPayloadSchema,
  connection_required: ConnectionRequiredInterruptPayloadSchema,
  desktop_required: DesktopRequiredInterruptPayloadSchema,
  external_event: ExternalEventInterruptPayloadSchema,
};

const HOOK_NAMES: Readonly<Record<HookKind, string>> = {
  approval: "revsmith.interrupt.approval",
  user_input: "revsmith.interrupt.user_input",
  connection_required: "revsmith.interrupt.connection_required",
  desktop_required: "revsmith.interrupt.desktop_required",
  external_event: "revsmith.interrupt.external_event",
};

export type WorkflowHookBridgeError =
  | { readonly kind: "validation_error"; readonly message: string }
  | { readonly kind: "vendor_error"; readonly message: string };

export interface WorkflowHookBridge {
  /**
   * Get the harness hook def for a given kind. The def's
   * `payloadSchema` is the RESUME payload schema
   * (`InterruptResumePayloadSchema`), used by `resumeHarnessHook` to
   * validate the inbound decision before vendor resume.
   */
  hookFor(kind: HookKind): HarnessHookDef<InterruptResumePayload>;
  /**
   * Validate the create payload against the kind-specific create
   * schema, build a display-safe envelope, and call the injected port
   * to obtain a vendor `hookToken`.
   */
  create(args: {
    readonly orgId: string;
    readonly kind: HookKind;
    readonly interruptId: string;
    readonly payload: unknown;
  }): Promise<
    Result<
      { readonly hookToken: string; readonly envelope: InterruptCreatedPayload },
      WorkflowHookBridgeError
    >
  >;
}

export interface CreateWorkflowHookBridgeArgs {
  readonly port: WorkflowHookPort;
}

export function createWorkflowHookBridge(
  args: CreateWorkflowHookBridgeArgs,
): WorkflowHookBridge {
  // Single resume schema across all kinds — see file header.
  const hooks: Record<HookKind, HarnessHookDef<InterruptResumePayload>> = {
    approval: defineHarnessHook<InterruptResumePayload>({
      name: HOOK_NAMES.approval,
      kind: "approval",
      payloadSchema: InterruptResumePayloadSchema,
    }),
    user_input: defineHarnessHook<InterruptResumePayload>({
      name: HOOK_NAMES.user_input,
      kind: "user_input",
      payloadSchema: InterruptResumePayloadSchema,
    }),
    connection_required: defineHarnessHook<InterruptResumePayload>({
      name: HOOK_NAMES.connection_required,
      kind: "connection_required",
      payloadSchema: InterruptResumePayloadSchema,
    }),
    desktop_required: defineHarnessHook<InterruptResumePayload>({
      name: HOOK_NAMES.desktop_required,
      kind: "desktop_required",
      payloadSchema: InterruptResumePayloadSchema,
    }),
    external_event: defineHarnessHook<InterruptResumePayload>({
      name: HOOK_NAMES.external_event,
      kind: "external_event",
      payloadSchema: InterruptResumePayloadSchema,
    }),
  };

  return {
    hookFor(kind) {
      // HookKindSchema parse rejects bad values from JS callers.
      return hooks[HookKindSchema.parse(kind)];
    },

    async create({ orgId, kind, interruptId, payload }) {
      // Validate the CREATE payload against the per-kind create schema.
      const createSchema = CREATE_PAYLOAD_SCHEMAS[HookKindSchema.parse(kind)];
      const createParsed = createSchema.safeParse(payload);
      if (!createParsed.success) {
        return err({
          kind: "validation_error",
          message: createParsed.error.issues[0]?.message ?? "invalid_create_payload",
        });
      }
      try {
        const result = await args.port.create({
          orgId,
          kind,
          interruptId,
          payload: createParsed.data,
        });
        const envelope = buildInterruptCreatedPayload({
          interruptId,
          kind,
          hookToken: result.hookToken,
          rawPayload: createParsed.data,
        });
        if (envelope.isErr()) {
          return err({
            kind: "validation_error",
            message: envelope.error.kind === "validation_error"
              ? envelope.error.message
              : "invalid_envelope",
          });
        }
        return ok({
          hookToken: result.hookToken as string,
          envelope: envelope.value,
        });
      } catch (cause) {
        return err({
          kind: "vendor_error",
          message: cause instanceof Error ? cause.message.slice(0, 256) : "vendor_error",
        });
      }
    },
  };
}
