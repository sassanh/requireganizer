/** A unit a text names: by the id of the module or the product level holding it, its id there, and its label as the text reads without the page, such as "coverage of REQ-04". */
export interface NamedUnit {
  scopeId: string;
  unitId: string;
  label: string;
}

/** A part of a text naming units: words, or a unit the page shows as its chip. */
export type UnitTextPart = string | NamedUnit;

/**
 * A text naming units, such as a refusal: the page shows each unit in it as
 * the unit's chip, and everything else reads it as plain text, each unit by
 * its label, as `String` and a template give it.
 */
export class UnitText {
  constructor(readonly parts: readonly UnitTextPart[]) {}

  toString(): string {
    return this.parts.map((part) => (typeof part === "string" ? part : part.label)).join("");
  }
}

/** Parts as one text, words next to each other joined and empty ones dropped. */
function textOfParts(each: readonly (string | number | NamedUnit | UnitText)[]): UnitText {
  const parts: UnitTextPart[] = [];
  for (const value of each) {
    for (const part of value instanceof UnitText ? value.parts : [typeof value === "number" ? String(value) : value]) {
      const last = parts.at(-1);
      if (typeof part === "string" && typeof last === "string") parts[parts.length - 1] = last + part;
      else if (part !== "") parts.push(part);
    }
  }
  return new UnitText(parts);
}

/** A text naming units, written as a template whose units and unit texts are interpolated as they are. */
export function unitText(strings: TemplateStringsArray, ...values: readonly (string | number | NamedUnit | UnitText)[]): UnitText {
  return textOfParts(strings.flatMap((text, index) => (index < values.length ? [text, values[index]!] : [text])));
}

/** Texts joined into one by `separator`, the units in each kept. */
export function joinedUnitText(texts: readonly (string | NamedUnit | UnitText)[], separator: string): UnitText {
  return textOfParts(texts.flatMap((text, index) => (index === 0 ? [text] : [separator, text])));
}

export class UserFacingError extends Error {
  /** The message with the units it names, where it names any. */
  readonly text: UnitText | null;

  constructor(message: string | UnitText, cause?: unknown) {
    super(String(message), cause === undefined ? undefined : { cause });
    this.name = "UserFacingError";
    this.text = message instanceof UnitText ? message : null;
  }
}

export function getUserFacingErrorMessage(
  error: unknown,
  fallback: string,
): string {
  return error instanceof UserFacingError ? error.message : fallback;
}

/** What a failure tells the person: its message, with the units it names, or `fallback` for a failure not meant for them. */
export function getUserFacingErrorText(error: unknown, fallback: string): string | UnitText {
  return error instanceof UserFacingError ? (error.text ?? error.message) : fallback;
}

/**
 * Whether the failure is a request timeout. Timeouts arrive the same way
 * rate limits do: the status and body baked into plain error text across
 * the error and its wrapped causes.
 */
export function isTimeoutError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (
      (current as { status?: unknown }).status === 504 ||
      (current as { statusCode?: unknown }).statusCode === 504 ||
      /\(\s*504\s*\)/.test(current.message) ||
      /timeout/i.test(current.message) ||
      /timed\s*out/i.test(current.message)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Whether the failure is the provider's rate limit. The agent surfaces
 * provider failures as plain errors with the status and body baked into
 * the message text, so match the pi-ai rendering (`(429)`) and the body
 * code (`rate_limit_exceeded`) across the error and its wrapped causes.
 */
export function isRateLimitError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (
      (current as { status?: unknown }).status === 429 ||
      (current as { statusCode?: unknown }).statusCode === 429 ||
      /\(\s*429\s*\)/.test(current.message) ||
      /rate_limit_exceeded/i.test(current.message) ||
      /rate limit exceeded/i.test(current.message)
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
