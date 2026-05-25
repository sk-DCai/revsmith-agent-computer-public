const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_STRING_LEN = 200;
const DEFAULT_MAX_ARRAY_ITEMS = 50;
const DEFAULT_MAX_OBJECT_KEYS = 50;
const DEFAULT_ERROR_MESSAGE_MAX_LEN = 500;

const SENSITIVE_KEY_PATTERN =
  /token|secret|key|password|authorization|bearer|cookie|credential|api[_-]?key|private[_-]?key/i;

const SECRET_VALUE_PATTERNS = [
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
];

export interface RedactValueOptions {
  readonly maxDepth?: number;
  readonly maxStringLen?: number;
  readonly maxArrayItems?: number;
  readonly maxObjectKeys?: number;
}

function truncateString(value: string, maxStringLen: number): string {
  if (value.length <= maxStringLen) {
    return value;
  }
  return `<truncated:${value.length}>`;
}

function redactString(value: string, maxStringLen: number): string {
  let redacted = value;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    redacted = redacted.replace(pattern, "<redacted>");
  }
  return truncateString(redacted, maxStringLen);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function redactRecurse(
  value: unknown,
  depth: number,
  options: Required<RedactValueOptions>,
  seen: WeakSet<object>,
): unknown {
  if (depth > options.maxDepth) {
    return "<truncated:depth>";
  }

  if (value === null) {
    return null;
  }

  const valueType = typeof value;
  if (valueType === "string") {
    return redactString(value as string, options.maxStringLen);
  }
  if (valueType === "number" || valueType === "boolean") {
    return value;
  }
  if (valueType === "undefined") {
    return undefined;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "<circular>";
    }
    seen.add(value);
    const out = value
      .slice(0, options.maxArrayItems)
      .map((item) => redactRecurse(item, depth + 1, options, seen));
    if (value.length > options.maxArrayItems) {
      out.push(`<truncated:${value.length - options.maxArrayItems}:items>`);
    }
    return out;
  }

  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      return "<circular>";
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value);
    for (const [key, nested] of entries.slice(0, options.maxObjectKeys)) {
      out[key] = SENSITIVE_KEY_PATTERN.test(key)
        ? "<redacted>"
        : redactRecurse(nested, depth + 1, options, seen);
    }
    if (entries.length > options.maxObjectKeys) {
      out.__truncated__ = {
        omittedKeyCount: entries.length - options.maxObjectKeys,
      };
    }
    return out;
  }

  return "<unsupported>";
}

export function redactValueForDisplay(
  value: unknown,
  options: RedactValueOptions = {},
): unknown {
  return redactRecurse(
    value,
    0,
    {
      maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
      maxStringLen: options.maxStringLen ?? DEFAULT_MAX_STRING_LEN,
      maxArrayItems: options.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS,
      maxObjectKeys: options.maxObjectKeys ?? DEFAULT_MAX_OBJECT_KEYS,
    },
    new WeakSet<object>(),
  );
}

export function redactTextForDisplay(
  value: string,
  maxStringLen: number = DEFAULT_MAX_STRING_LEN,
): string {
  return redactString(value, maxStringLen);
}

export function sanitizeErrorMessage(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value);
  return redactTextForDisplay(message, DEFAULT_ERROR_MESSAGE_MAX_LEN);
}
