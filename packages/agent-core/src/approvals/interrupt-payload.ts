// Phase 09 — interrupt payload schemas (one per HookKind).
//
// Per `docs/contracts/interrupt-contract.md` payloads must be
// display-safe; raw tool args are redacted/summarized via
// `redactToolArgsForDisplay` before construction.
//
// Schemas are intentionally narrow — UI-rendering descriptors live in
// `approval-card-descriptor.ts` and reuse these payloads under the hood.

import { z } from "zod";
import { ApprovalCategorySchema } from "./category.js";
import { RiskLevelSchema } from "./risk-level.js";

const BoundedString = (max: number): z.ZodType<string> =>
  z.string().min(1).max(max);

const InterruptIdSchema = z.string().min(1).max(128);
const ActorIdSchema = z.string().min(1).max(128);

// ---------------------------------------------------------------------------
// approval
// ---------------------------------------------------------------------------

export const ApprovalInterruptPayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    intent: BoundedString(256),
    category: ApprovalCategorySchema,
    riskLevel: RiskLevelSchema,
    actionType: BoundedString(128),
    toolName: BoundedString(64),
    // Bounded redacted summary string (already display-safe).
    summary: z.string().max(2000).optional(),
    // Display-safe redacted args (output of redactToolArgsForDisplay).
    displayArgs: z.unknown(),
    // Optional copy snapshot. UI may re-render copy from category +
    // intent + folder, but having a server-side snapshot keeps replays
    // visually stable.
    copyHeadline: BoundedString(200).optional(),
    copyDetail: z.string().max(800).optional(),
    grantId: z.string().min(1).max(128).optional(),
  })
  .strict();

export type ApprovalInterruptPayload = z.infer<
  typeof ApprovalInterruptPayloadSchema
>;

// ---------------------------------------------------------------------------
// user_input
// ---------------------------------------------------------------------------

export const UserInputInterruptPayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    prompt: BoundedString(2000),
    // Optional JSON-Schema-ish hint for the expected response shape.
    // Phase 09 ships only `text` + `choice`; richer kinds land later.
    expectedKind: z.enum(["text", "choice", "boolean"]),
    choices: z.array(BoundedString(120)).max(20).optional(),
  })
  .strict();

export type UserInputInterruptPayload = z.infer<
  typeof UserInputInterruptPayloadSchema
>;

// ---------------------------------------------------------------------------
// connection_required
// ---------------------------------------------------------------------------

export const ConnectionRequiredInterruptPayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    appSlug: BoundedString(64),
    requiredScopes: z.array(BoundedString(128)).max(32),
    existingConnectionId: BoundedString(128).optional(),
    reason: z.string().max(800).optional(),
  })
  .strict();

export type ConnectionRequiredInterruptPayload = z.infer<
  typeof ConnectionRequiredInterruptPayloadSchema
>;

// ---------------------------------------------------------------------------
// desktop_required
// ---------------------------------------------------------------------------

export const DesktopRequiredCapabilitySchema = z.enum([
  "file",
  "shell",
  "result_ref_local",
]);

export const DesktopRequiredInterruptPayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    capabilities: z.array(DesktopRequiredCapabilitySchema).min(1).max(8),
    requiredGrantIds: z.array(BoundedString(128)).max(16),
    reason: z.string().max(800).optional(),
  })
  .strict();

export type DesktopRequiredInterruptPayload = z.infer<
  typeof DesktopRequiredInterruptPayloadSchema
>;

// ---------------------------------------------------------------------------
// external_event
// ---------------------------------------------------------------------------

export const ExternalEventInterruptPayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    expectedEventName: BoundedString(128),
    // Stable handle the wait references when a matching event arrives.
    waitKey: BoundedString(128),
    // Optional schedule deadline (epoch ms). Implementations may resume
    // with a `timeout` decision when this passes.
    deadlineAt: z.number().int().positive().optional(),
    reason: z.string().max(800).optional(),
  })
  .strict();

export type ExternalEventInterruptPayload = z.infer<
  typeof ExternalEventInterruptPayloadSchema
>;

// ---------------------------------------------------------------------------
// resume payloads — what the caller sends back when resolving an interrupt
// ---------------------------------------------------------------------------

export const InterruptResumeDecisionSchema = z.enum([
  "allow",
  "deny",
  "edit",
  "timeout",
]);
export type InterruptResumeDecision = z.infer<
  typeof InterruptResumeDecisionSchema
>;

export const InterruptResumePayloadSchema = z
  .object({
    interruptId: InterruptIdSchema,
    actor: z.object({ id: ActorIdSchema }),
    decision: InterruptResumeDecisionSchema,
    reason: z.string().max(800).optional(),
    editedArgs: z.unknown().optional(),
    grantMode: z.enum(["none", "reuse"]).optional(),
  })
  .strict();
export type InterruptResumePayload = z.infer<
  typeof InterruptResumePayloadSchema
>;
