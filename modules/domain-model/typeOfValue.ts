import { type AlternativeFieldDefinition, chosenItems, type OneOfFieldDefinition, type RecordContent, recordValue, textValue } from "workflow";

import { KINDS_OF_VALUE, SET_OF_WORDS } from "./identifiers";
import { type ModelReading, offeredOf } from "./model";

/** A kind of value, such as date. */
export type KindOfValue = (typeof KINDS_OF_VALUE)[number];

/** The type of a value as the model gives it: a kind of value, or a set of words whose words are its values, by the set's id. */
export type TypeOfValue = { value: KindOfValue } | { words: string };

/** The name of the field a value's type is written in, wherever it is written. */
const TYPE = "type";

/** The alternatives every type of value is written in. */
const TYPE_OF_VALUE_ALTERNATIVES: readonly AlternativeFieldDefinition[] = [
  { name: "value", label: "Kind of value", description: `One of ${KINDS_OF_VALUE.join(", ")}.`, type: "choice", options: KINDS_OF_VALUE, required: false },
  {
    name: "words",
    label: "Set of words",
    description: "A set of words of the model, whose words are its values.",
    type: "items",
    of: SET_OF_WORDS,
    shows: "name",
    single: true,
    required: false,
    otherScopesToo: true,
    offered: offeredOf(SET_OF_WORDS, "set of words"),
  },
];

/** The field a value's type is written in: exactly one of a kind of value, a set of words, or one of `more`. */
export function typeField(description: string, more: readonly AlternativeFieldDefinition[] = []): OneOfFieldDefinition {
  return { name: TYPE, label: "Type", description, type: "one of", alternatives: [...TYPE_OF_VALUE_ALTERNATIVES, ...more], required: true };
}

/** The type a record holding a `typeField` writes, as the alternative it holds; null for none. */
export function writtenType(holder: RecordContent | null): RecordContent | null {
  return holder == null ? null : recordValue(holder[TYPE]);
}

/** The type of value a written type holds; null for none, or for an alternative other than a kind of value or a set of words. */
export function typeOfValue(written: RecordContent | null): TypeOfValue | null {
  if (written == null) return null;
  const value = KINDS_OF_VALUE.find((kind) => kind === textValue(written.value));
  if (value != null) return { value };
  const words = chosenItems(written.words)[0];
  return words == null ? null : { words };
}

/** The type a record holding a `typeField` writes, as the page reads it: a kind of value, or the name of a set of words; "none chosen" for none. */
export function typeNameIn(model: ModelReading, holder: RecordContent): string {
  return model.typeName(typeOfValue(writtenType(holder)));
}
