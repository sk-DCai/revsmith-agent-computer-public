// Phase 09 — risk level enum.
//
// Aligns with the Convex `riskLevelValidator` shipped in
// `packages/convex/convex/approvals.ts`. Treat as a closed union — UI
// renders, callers map; do not extend without a contract update.

import { z } from "zod";

export const RiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);

export type RiskLevel = z.infer<typeof RiskLevelSchema>;

const RANK: Readonly<Record<RiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export function compareRisk(a: RiskLevel, b: RiskLevel): number {
  return RANK[a] - RANK[b];
}

export function isHighRisk(level: RiskLevel): boolean {
  return RANK[level] >= RANK.high;
}
