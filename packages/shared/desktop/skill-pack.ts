import { z } from "zod";
import { jsonValueSchema } from "./json";

export const skillPackRiskProfileValues = [
  "low",
  "medium",
  "high",
] as const;

export const skillPackRiskProfileSchema = z.enum(skillPackRiskProfileValues);

export const skillPackManifestSchema = z.object({
  name: z.string().min(1),
  title: z.string().min(1),
  version: z.string().min(1),
  roleHints: z.array(z.string().min(1)),
  requiredTools: z.array(z.string().min(1)),
  optionalTools: z.array(z.string().min(1)),
  riskProfile: skillPackRiskProfileSchema,
  description: z.string().min(1).optional(),
  metadata: z.record(z.string(), jsonValueSchema).optional(),
});

export type SkillPackRiskProfile = z.infer<typeof skillPackRiskProfileSchema>;
export type SkillPackManifest = z.infer<typeof skillPackManifestSchema>;
