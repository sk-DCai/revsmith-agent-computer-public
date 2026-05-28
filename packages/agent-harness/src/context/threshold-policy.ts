export const DEFAULT_CONTEXT_TOKEN_LIMIT = 100_000;
export const COMPACTION_TRIGGER_RATIO = 0.8;
export const RECENT_MESSAGES_TO_KEEP = 10;

export interface CompactionThresholdPolicy {
  readonly tokenLimit: number;
  readonly triggerRatio: number;
  readonly recentMessagesToKeep: number;
  shouldCompact(estimatedTokens: number): boolean;
  compactionThreshold(): number;
}

export function createThresholdPolicy(
  overrides?: Partial<{
    tokenLimit: number;
    triggerRatio: number;
    recentMessagesToKeep: number;
  }>,
): CompactionThresholdPolicy {
  const tokenLimit = overrides?.tokenLimit ?? DEFAULT_CONTEXT_TOKEN_LIMIT;
  const triggerRatio = overrides?.triggerRatio ?? COMPACTION_TRIGGER_RATIO;
  const recentMessagesToKeep =
    overrides?.recentMessagesToKeep ?? RECENT_MESSAGES_TO_KEEP;

  if (!Number.isFinite(tokenLimit) || tokenLimit <= 0) {
    throw new Error(
      `tokenLimit must be a positive finite number, got ${tokenLimit}`,
    );
  }
  if (!Number.isInteger(recentMessagesToKeep) || recentMessagesToKeep < 0) {
    throw new Error(
      `recentMessagesToKeep must be a non-negative integer, got ${recentMessagesToKeep}`,
    );
  }
  if (triggerRatio <= 0 || triggerRatio > 1) {
    throw new Error(
      `triggerRatio must be in the range (0, 1], got ${triggerRatio}`,
    );
  }

  return {
    tokenLimit,
    triggerRatio,
    recentMessagesToKeep,
    compactionThreshold(): number {
      return tokenLimit * triggerRatio;
    },
    shouldCompact(estimatedTokens: number): boolean {
      return estimatedTokens >= this.compactionThreshold();
    },
  };
}
