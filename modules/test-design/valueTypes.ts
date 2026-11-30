import { KINDS_OF_VALUE, ModelReading, SET_OF_WORDS, THING } from "domain-model";
import { chosenItems, type FieldDefinition, type FieldPlace, flagValue, type ItemsFieldDefinition, type ModuleReader, type Offer, type RecordContent, textValue } from "workflow";

/** A kind of value a fact of the model can take, other than a set of words. */
export type KindOfValue = (typeof KINDS_OF_VALUE)[number];

/** The units a duration is written with: milliseconds, seconds, minutes, hours or days. */
export const DURATION_UNITS = ["ms", "s", "min", "h", "d"] as const;

/** A value's type: a kind of value, a thing or a set of words of the model the module sees, or a list of one of them. */
export interface ValueType {
  base: { value: KindOfValue } | { thing: string } | { words: string };
  list: boolean;
  possiblyEmpty: boolean;
}

export const DURATION: ValueType = { base: { value: "duration" }, list: false, possiblyEmpty: false };

/** The model a module of Test design sees: its own and the product-wide one. */
function modelOf(module: ModuleReader): ModelReading {
  return new ModelReading(module, "module");
}

/** An items field choosing a thing or a set of words of the model, offering those the module sees. */
function modelField(name: string, label: string, kind: string, what: string): ItemsFieldDefinition {
  return {
    name,
    label,
    description: `A ${what} of the model, by code, instead of a kind of value.`,
    type: "items",
    of: kind,
    shows: "name",
    single: true,
    required: false,
    productLevelToo: true,
    offered: (place: FieldPlace): Offer => ({
      values: modelOf(place.module).offered(kind),
      rule: `a ${what} of this module's model, or a product-wide one that no ${what} of this module shares a name with.`,
    }),
  };
}

const KIND_OF_VALUE_FIELD: FieldDefinition = {
  name: "value",
  label: "Kind of value",
  description: `One of ${KINDS_OF_VALUE.join(", ")}; or leave it empty and choose a set of words or a thing of the model.`,
  type: "choice",
  options: KINDS_OF_VALUE,
  required: false,
};

const LIST_AND_EMPTY_FIELDS: readonly FieldDefinition[] = [
  { name: "list", label: "List", description: "A list of values of that type.", type: "flag", required: false },
  {
    name: "possiblyEmpty",
    label: "Possibly empty",
    description: 'Whether it may be empty: its empty value is chosen as empty, never written. A value of the same type never empty also fits it.',
    type: "flag",
    required: false,
  },
];

/** The fields a type of an input or a result is written in. */
export const TYPE_FIELDS: readonly FieldDefinition[] = [
  KIND_OF_VALUE_FIELD,
  modelField("words", "Set of words", SET_OF_WORDS, "set of words"),
  modelField("thing", "Thing", THING, "thing"),
  ...LIST_AND_EMPTY_FIELDS,
];

/** The fields a table column's type is written in: any type but a thing or a list of things. */
export const COLUMN_TYPE_FIELDS: readonly FieldDefinition[] = [KIND_OF_VALUE_FIELD, modelField("words", "Set of words", SET_OF_WORDS, "set of words"), ...LIST_AND_EMPTY_FIELDS];

/** A written type as a type, or why it is not one. */
export function parseType(record: RecordContent | null): { type: ValueType } | { problem: string } {
  if (record == null) return { problem: "has no type." };
  const value = textValue(record.value);
  const thing = chosenItems(record.thing)[0];
  const words = chosenItems(record.words)[0];
  const chosen = [value !== "", thing != null, words != null].filter(Boolean).length;
  if (chosen !== 1) return { problem: "must have exactly one of a kind of value, a set of words or a thing." };
  const base = value !== "" ? { value: value as KindOfValue } : thing != null ? { thing } : { words: words! };
  return { type: { base, list: flagValue(record.list), possiblyEmpty: flagValue(record.possiblyEmpty) } };
}

/** A written type as a type, or null when it is none or not one. */
export function typeOf(record: RecordContent | null): ValueType | null {
  const parsed = parseType(record);
  return "type" in parsed ? parsed.type : null;
}

/** Whether a value of type `value` fits a place of type `place`: their base and list agree, and either the place may be empty or the value never is. */
export function fitsType(value: ValueType, place: ValueType): boolean {
  return JSON.stringify(value.base) === JSON.stringify(place.base) && value.list === place.list && (place.possiblyEmpty || !value.possiblyEmpty);
}

/** The type of one value of a list. */
export function elementType(type: ValueType): ValueType {
  return { base: type.base, list: false, possiblyEmpty: false };
}

/** Whether a value of the type is an entity, an instance of a thing of the model, or a list of entities. */
export function holdsEntities(type: ValueType): boolean {
  return "thing" in type.base;
}

/** A type as the spec owner reads it, such as "possibly empty list of Order". */
export function describeType(type: ValueType, module: ModuleReader): string {
  const base = "value" in type.base ? type.base.value : modelOf(module).nameOf("thing" in type.base ? type.base.thing : type.base.words);
  return `${type.possiblyEmpty ? "possibly empty " : ""}${type.list ? "list of " : ""}${base}`;
}

/** The types whose values fit a place of the type, as the spec owner reads them, such as "possibly empty whole number or whole number". */
export function describeFittingTypes(place: ValueType, module: ModuleReader): string {
  const described = describeType(place, module);
  return place.possiblyEmpty ? `${described} or ${describeType({ ...place, possiblyEmpty: false }, module)}` : described;
}

/** A written type as the spec owner reads it, or "none". */
export function describeWrittenType(record: RecordContent | null, module: ModuleReader): string {
  const type = typeOf(record);
  return type == null ? "none" : describeType(type, module);
}

/** The entries of a written list, such as [1, 2] or ["a, b", "c"], or null when it is not written as a list. */
function listEntries(written: string): string[] | null {
  const trimmed = written.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1);
  if (inner.trim() === "") return [];
  const entries: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index]!;
    if (quoted && character === "\\") {
      current += character + (inner[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (character === '"') quoted = !quoted;
    if (character === "," && !quoted) {
      entries.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  entries.push(current.trim());
  return entries;
}

/** Why a written literal is not a value of the type, or null when it is one. */
export function literalProblem(type: ValueType, written: string, module: ModuleReader): string | null {
  const described = describeType(type, module);
  if (type.list) {
    const entries = listEntries(written);
    if (entries == null) return `${written} is not a list; a ${described} is written as [first, second].`;
    if (entries.length === 0) return type.possiblyEmpty ? "[] is not a value; to give no value, choose empty." : `[] is empty, but ${described} is not possibly empty.`;
    for (const entry of entries) {
      const problem = literalProblem(elementType(type), entry, module);
      if (problem != null) return problem;
    }
    return null;
  }
  if ("thing" in type.base) {
    return `an entity is never written as a value; take ${described} from the result of an earlier named step${type.possiblyEmpty ? ", or choose empty" : ""}.`;
  }
  // Where the type may be empty, a refused value also says how to give none.
  const withEmptyHint = (problem: string | null) =>
    problem == null || !type.possiblyEmpty ? problem : `${problem.replace(/\.$/, "")}; to give no value, choose empty.`;
  if ("words" in type.base) {
    const model = modelOf(module);
    const set = model.entry(type.base.words);
    const known = set == null ? [] : model.wordsOf(set);
    return withEmptyHint(known.includes(written) ? null : `${written} is not a word of ${described}; it is one of ${known.join(", ")}.`);
  }
  return withEmptyHint(kindOfValueLiteralProblem(type.base.value, type.possiblyEmpty, written, described));
}

/** Whether a year, month and day name a day of the calendar. */
function isCalendarDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether a written date, such as 2026-11-29, is a day of the calendar. */
function isDate(written: string): boolean {
  const match = DATE.exec(written);
  return match != null && isCalendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** Why a written literal is not a value of a kind of value, or null when it is one. */
function kindOfValueLiteralProblem(kind: KindOfValue, possiblyEmpty: boolean, written: string, described: string): string | null {
  switch (kind) {
    case "text": {
      if (!/^".*"$/s.test(written)) return `${written} is not a text; write a text in double quotes, such as "red shoes".`;
      let text: string;
      try {
        text = JSON.parse(written) as string;
      } catch {
        return `${written} is not a text; write a text in double quotes, with \\" for a quote inside it.`;
      }
      if (text !== "") return null;
      return possiblyEmpty ? '"" is not a value; to give no value, choose empty.' : `"" is empty, but ${described} is not possibly empty.`;
    }
    case "whole number":
      return /^-?\d+$/.test(written) ? null : `${written} is not a whole number.`;
    case "decimal number":
      return /^-?\d+(\.\d+)?$/.test(written) ? null : `${written} is not a decimal number; write it with a point, such as 2.5.`;
    case "date":
      return isDate(written) ? null : `${written} is not a date; write it as year-month-day, such as 2026-11-29.`;
    case "time of day":
      return TIME_OF_DAY.test(written) ? null : `${written} is not a time of day; write it as hours and minutes, such as 14:05.`;
    case "date and time": {
      const [date, time, ...rest] = written.split(" ");
      return rest.length === 0 && date != null && time != null && isDate(date) && TIME_OF_DAY.test(time)
        ? null
        : `${written} is not a date and time; write a date and a time of day, such as 2026-11-29 14:05.`;
    }
    case "yes or no":
      return written === "yes" || written === "no" ? null : `${written} is neither yes nor no.`;
    case "duration":
      return new RegExp(`^\\d+(\\.\\d+)? ?(${DURATION_UNITS.join("|")})$`).test(written)
        ? null
        : `${written} is not a duration; write a number and a unit of ${DURATION_UNITS.join(", ")}, such as 200 ms.`;
  }
}

/** Why the empty value, chosen, is not a value of the type, or null when it is one. */
export function emptyProblem(type: ValueType, module: ModuleReader): string | null {
  return type.possiblyEmpty ? null : `empty is chosen, but ${describeType(type, module)} is not possibly empty.`;
}

/** The comparisons a Then step offers, by their stored names. */
export const COMPARISONS = ["equals", "differs from", "has the same values as", "at most", "at least", "contains", "does not contain"] as const;

export type Comparison = (typeof COMPARISONS)[number];

/** A comparison as it reads in a Then sentence. */
export function comparisonWords(comparison: string): string {
  return comparison === "at most" || comparison === "at least" ? `is ${comparison}` : comparison;
}

/** The comparisons the type of what a Then step compares allows. */
export function comparisonsFor(type: ValueType): Comparison[] {
  const ordered = !type.list && "value" in type.base && ["whole number", "decimal number", "duration"].includes(type.base.value);
  return [
    "equals",
    "differs from",
    ...(type.list ? (["has the same values as", "contains", "does not contain"] as const) : []),
    ...(ordered ? (["at most", "at least"] as const) : []),
  ];
}

/** The type of the expected value a comparison takes for what it compares: one entry for contains and does not contain, the same type otherwise. */
export function expectedTypeOf(comparison: string, compared: ValueType): ValueType {
  return comparison === "contains" || comparison === "does not contain" ? elementType(compared) : compared;
}
