import { NAME_FORMS, NameForm, type NameForms, type ShownParts } from "workflow";

/** The field of a thing that holds its name in each form; the capitalized singular is its name. */
export const THING_NAME_FIELDS: Readonly<Record<NameForm, string>> = {
  [NameForm.CapitalizedSingular]: "name",
  [NameForm.LowercaseSingular]: "lowercaseName",
  [NameForm.CapitalizedPlural]: "plural",
  [NameForm.LowercasePlural]: "lowercasePlural",
};

/** A thing's name in each form, as its fields hold them. */
export function thingNameForms(parts: ShownParts): NameForms {
  return Object.fromEntries(NAME_FORMS.map((form) => [form, parts.text(THING_NAME_FIELDS[form])])) as Record<NameForm, string>;
}

/**
 * A name as it is written inside a sentence: each word's first letter
 * lowercase, where the rest of the word has no capital, so "Due Date" is
 * "due date" while "URL" and "API key" keep their capitals.
 */
export function lowercaseName(name: string): string {
  return name.replace(/\p{L}[^\s]*/gu, (word) => (/\p{Lu}/u.test(word.slice(1)) ? word : word.charAt(0).toLocaleLowerCase() + word.slice(1)));
}

/** Plurals that no ending makes, by the singular, lowercase. */
const IRREGULAR_PLURALS: Readonly<Record<string, string>> = {
  person: "people",
  child: "children",
  man: "men",
  woman: "women",
  mouse: "mice",
  foot: "feet",
  tooth: "teeth",
  goose: "geese",
};

/**
 * One word's plural as English most often makes it, kept in the word's own
 * case. A word ending in "s" after a letter other than "s", "u" or "i", as
 * "rules" or "series", is taken as plural already.
 */
function pluralWord(word: string): string {
  const irregular = IRREGULAR_PLURALS[word.toLocaleLowerCase()];
  if (irregular != null) return word.charAt(0) === word.charAt(0).toLocaleUpperCase() ? irregular.charAt(0).toLocaleUpperCase() + irregular.slice(1) : irregular;
  if (word.length > 1 && word === word.toLocaleUpperCase()) return `${word}s`;
  if (/[^siu]s$/i.test(word)) return word;
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/**
 * A name's plural as English most often makes it, for the writer to correct:
 * the plural of the word before its first " of ", as "Sets of words", or else
 * of its last word.
 */
export function pluralName(name: string): string {
  const of = name.indexOf(" of ");
  const head = of < 0 ? name : name.slice(0, of);
  const match = /(\S+)$/.exec(head);
  if (match == null) return name;
  return `${head.slice(0, match.index)}${pluralWord(match[1]!)}${name.slice(head.length)}`;
}
