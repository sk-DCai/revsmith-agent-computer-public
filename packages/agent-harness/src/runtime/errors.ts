import { z } from "zod";

const VendorErrorSchema = z.object({
  kind: z.literal("vendor_error"),
  vendor: z.enum(["workflow", "workflow_ai", "ai_sdk"]),
  message: z.string(),
  cause: z.string().optional(),
});

const ValidationErrorSchema = z.object({
  kind: z.literal("validation_error"),
  path: z.array(z.union([z.string(), z.number()])).readonly(),
  message: z.string(),
});

const CancelledErrorSchema = z.object({
  kind: z.literal("cancelled"),
  reason: z.string(),
});

const InterruptRequiredSchema = z.object({
  kind: z.literal("interrupt_required"),
  hookKind: z.enum([
    "approval",
    "user_input",
    "connection_required",
    "desktop_required",
    "external_event",
  ]),
  hookToken: z.string(),
});

const ToolErrorSchema = z.object({
  kind: z.literal("tool_error"),
  toolName: z.string(),
  code: z.string(),
  message: z.string(),
});

const ProgrammerErrorSchema = z.object({
  kind: z.literal("programmer_error"),
  message: z.string(),
  stack: z.string().optional(),
});

export const HarnessErrorSchema = z.discriminatedUnion("kind", [
  VendorErrorSchema,
  ValidationErrorSchema,
  CancelledErrorSchema,
  InterruptRequiredSchema,
  ToolErrorSchema,
  ProgrammerErrorSchema,
]);

export type HarnessError = z.infer<typeof HarnessErrorSchema>;

export function toHarnessError(value: unknown): HarnessError {
  const parsed = HarnessErrorSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  if (value instanceof Error) {
    return {
      kind: "programmer_error",
      message: value.message,
      stack: value.stack,
    };
  }
  return {
    kind: "programmer_error",
    message: String(value),
  };
}
