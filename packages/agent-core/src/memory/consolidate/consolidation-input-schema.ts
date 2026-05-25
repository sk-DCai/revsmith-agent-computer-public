import { z } from "zod";
import { MemoryScopeSchema } from "../scope.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export const ConsolidationInputSchema = z.object({
  orgId: z.string().min(1),
  employeeId: z.string().min(1),
  sourceConversationId: z.string().min(1),
  scopes: z.array(MemoryScopeSchema).min(1),
  lookbackMs: z.number().int().positive().default(SEVEN_DAYS_MS),
  maxItemsToConsider: z.number().int().positive().max(200).default(100),
  now: z.number().int().nonnegative(),
}).superRefine((input, ctx) => {
  for (const [index, scope] of input.scopes.entries()) {
    if (scope.orgId !== input.orgId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopes", index, "orgId"],
        message: "scope orgId must match consolidation orgId",
      });
      continue;
    }

    if (scope.kind !== "employee" && scope.kind !== "employeeDigests") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopes", index, "kind"],
        message:
          "memory consolidation only supports employee-isolated scopes in Phase 07",
      });
      continue;
    }

    if (scope.employeeId !== input.employeeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["scopes", index, "employeeId"],
        message: "scope employeeId must match consolidation employeeId",
      });
    }
  }
});

export type ConsolidationInput = z.infer<typeof ConsolidationInputSchema>;
