export const flagNames = [
  "desktopAlpha",
  "capabilityNodes",
  "localBridge",
  "browserHarness",
  "aionPreviewPanel",
  "skillPacks",
  "telegramAlpha",
  "whatsappAlpha",
  "localFiles",
  "cuaBeta",
  "daytonaToolsVisible",
] as const;

export type FlagName = (typeof flagNames)[number];

export type FlagSnapshot = Record<FlagName, boolean>;

export interface FlagDefinition {
  readonly name: FlagName;
  readonly envVar: string;
  readonly publicEnvVar: string;
  readonly defaultValue: boolean;
}

export type FlagEnv = Record<string, string | undefined>;

export interface FlagProvider {
  getFlag(name: FlagName, defaultValue: boolean): boolean;
}

export const flagDefinitions: Record<FlagName, FlagDefinition> = {
  desktopAlpha: defineFlag("desktopAlpha", false),
  capabilityNodes: defineFlag("capabilityNodes", false),
  localBridge: defineFlag("localBridge", false),
  browserHarness: defineFlag("browserHarness", false),
  aionPreviewPanel: defineFlag("aionPreviewPanel", false),
  skillPacks: defineFlag("skillPacks", false),
  telegramAlpha: defineFlag("telegramAlpha", false),
  whatsappAlpha: defineFlag("whatsappAlpha", false),
  localFiles: defineFlag("localFiles", false),
  cuaBeta: defineFlag("cuaBeta", false),
  daytonaToolsVisible: defineFlag("daytonaToolsVisible", false),
};

const trueValues = new Set(["1", "true", "yes", "on", "enabled"]);
const falseValues = new Set(["0", "false", "no", "off", "disabled"]);

let activeProvider: FlagProvider = createEnvFlagProvider();

export function getFlag(name: FlagName, defaultValue: boolean): boolean {
  return activeProvider.getFlag(name, defaultValue);
}

export function getConfiguredFlag(name: FlagName): boolean {
  return getFlag(name, flagDefinitions[name].defaultValue);
}

export function getFlagSnapshot(env: FlagEnv = getProcessEnv()): FlagSnapshot {
  return Object.fromEntries(
    flagNames.map((name) => [
      name,
      readEnvFlag(name, env) ?? flagDefinitions[name].defaultValue,
    ]),
  ) as FlagSnapshot;
}

export function createEnvFlagProvider(env: FlagEnv = getProcessEnv()): FlagProvider {
  return {
    getFlag(name, defaultValue) {
      return readEnvFlag(name, env) ?? defaultValue;
    },
  };
}

export function setFlagProvider(provider: FlagProvider): () => void {
  const previousProvider = activeProvider;
  activeProvider = provider;

  return () => {
    activeProvider = previousProvider;
  };
}

export function isFlagName(name: string): name is FlagName {
  return flagNames.includes(name as FlagName);
}

export function readEnvFlag(
  name: FlagName,
  env: FlagEnv = getProcessEnv(),
): boolean | undefined {
  const definition = flagDefinitions[name];
  const rawValue = env[definition.envVar] ?? env[definition.publicEnvVar];

  return parseFlagValue(rawValue);
}

export function parseFlagValue(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();

  if (trueValues.has(normalized)) {
    return true;
  }

  if (falseValues.has(normalized)) {
    return false;
  }

  return undefined;
}

function defineFlag(name: FlagName, defaultValue: boolean): FlagDefinition {
  const envName = toScreamingSnake(name);

  return {
    name,
    envVar: `REVSMITH_FLAG_${envName}`,
    publicEnvVar: `NEXT_PUBLIC_REVSMITH_FLAG_${envName}`,
    defaultValue,
  };
}

function toScreamingSnake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

function getProcessEnv(): FlagEnv {
  if (typeof process === "undefined") {
    return {};
  }

  return process.env;
}
