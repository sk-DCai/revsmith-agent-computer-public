import { type Result, err } from "neverthrow";
import { z } from "zod";
import { type HarnessError } from "./errors.js";
import { AgentRunIdSchema } from "./run-config.js";

const ResumeActorSchema = z.object({
  kind: z.enum(["user", "service"]),
  id: z.string().min(1),
  orgId: z.string().min(1).optional(),
});

export const ResumeRequestSchema = z.object({
  agentRunId: AgentRunIdSchema,
  hookToken: z.string().min(1),
  payload: z.unknown(),
  actor: ResumeActorSchema,
  idempotencyKey: z.string().min(1),
});

export type ResumeRequest = z.infer<typeof ResumeRequestSchema>;

export const ResumeOutcomeSchema = z.object({
  resumed: z.boolean(),
  reason: z.string().optional(),
});

export type ResumeOutcome = z.infer<typeof ResumeOutcomeSchema>;

export type ResumeHandler = (
  input: ResumeRequest,
) => Promise<Result<ResumeOutcome, HarnessError>>;

export async function resumeRunFromCheckpoint(
  input: ResumeRequest,
  handler: ResumeHandler,
): Promise<Result<ResumeOutcome, HarnessError>> {
  const parsed = ResumeRequestSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return err({
      kind: "validation_error",
      path: first ? first.path.map((p) => (typeof p === "number" ? p : String(p))) : [],
      message: first ? first.message : "invalid resume request",
    });
  }
  return handler(parsed.data as ResumeRequest);
}
