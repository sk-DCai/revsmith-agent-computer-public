// Phase 09 — risk level enum. Phase 17 #16: SINGLE zod source.
//
// This is the ONE zod schema for the risk union across the monorepo. Other
// packages must import `RiskLevelSchema` from here (re-exported by
// `@revsmith/agent-core`) instead of re-declaring `z.enum(["low", ...])`.
//
// The canonical STRING-UNION TYPE lives in `@revsmith/shared`
// (`ApprovalRisk` / `RiskLevel`). We re-derive this zod enum from a tuple and
// pin it to the shared union with the `AssertSameUnion` type-level check below,
// so the zod enum and the shared string union can never silently drift.
//
// Aligns with the Convex `riskLevelValidator` shipped in
// `packages/convex/convex/approvals.ts` (kept structurally separate — Convex
// validators cannot import zod — but referenced there in lockstep comments).
// Treat as a closed union — UI renders, callers map; do not extend without a
// contract update in `@revsmith/shared/enums.ts`.

import type { ApprovalRisk as SharedRiskLevel } from "@revsmith/shared";
import { z } from "zod";

// Tuple form keeps the zod enum and the type-level assertion in lockstep.
const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;

export const RiskLevelSchema = z.enum(RISK_LEVELS);

export type RiskLevel = z.infer<typeof RiskLevelSchema>;

// Compile-time lockstep guard: fails `tsc` if this zod enum and the shared
// canonical `ApprovalRisk` union ever diverge in members. Both assignments
// must hold (mutual assignability == set equality for string unions).
type AssertExtends<A extends B, B> = true;
type _RiskLevelMatchesShared = AssertExtends<RiskLevel, SharedRiskLevel> &
  AssertExtends<SharedRiskLevel, RiskLevel>;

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
