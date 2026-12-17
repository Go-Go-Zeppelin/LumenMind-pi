const SENSITIVE_PATTERNS: RegExp[] = [
  /(?<!\d)\d{17}[\dXx](?!\d)/g,
  /(?<!\d)(?:\d[ -]?){16,19}(?!\d)/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
];

/** Replace sensitive digits with '*' while preserving text length and offsets. */
export function maskSensitiveText(text: string): string {
  let masked = text;
  for (const pattern of SENSITIVE_PATTERNS) {
    masked = masked.replace(pattern, (match) => match.replace(/[0-9A-Za-z]/g, "*"));
  }
  return masked;
}

export function maskUnknown(value: unknown): unknown {
  if (typeof value === "string") return maskSensitiveText(value);
  if (Array.isArray(value)) return value.map(maskUnknown);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, maskUnknown(child)]));
  }
  return value;
}
