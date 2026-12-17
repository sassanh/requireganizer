/**
 * A form an item's name takes where a marked mention shows it in a
 * sentence: singular or plural, capitalized as at the start of a sentence or
 * lowercase as inside one. Two forms of a name may be written alike, such as
 * the singular and the plural of "Sheep", yet a mention keeps the form it
 * gives, so it follows the item's name in that form when the name changes.
 */
export enum NameForm {
  CapitalizedSingular = "capitalized-singular",
  LowercaseSingular = "lowercase-singular",
  CapitalizedPlural = "capitalized-plural",
  LowercasePlural = "lowercase-plural",
}

/** Every form of a name, in the order a list of them shows them. */
export const NAME_FORMS: readonly NameForm[] = [NameForm.CapitalizedSingular, NameForm.LowercaseSingular, NameForm.CapitalizedPlural, NameForm.LowercasePlural];

/** Each form of a name as the page names it. */
export const NAME_FORM_LABELS: Readonly<Record<NameForm, string>> = {
  [NameForm.CapitalizedSingular]: "capitalized singular",
  [NameForm.LowercaseSingular]: "lowercase singular",
  [NameForm.CapitalizedPlural]: "capitalized plural",
  [NameForm.LowercasePlural]: "lowercase plural",
};

/** An item's name in each of its forms. */
export type NameForms = Readonly<Record<NameForm, string>>;

/** The form a marked mention's address gives; null for anything else. */
export function nameFormOf(written: string): NameForm | null {
  return NAME_FORMS.find((form) => form === written) ?? null;
}

/** An item as a marked mention shows it: by its name where its kind gives its items names, else by its code; and, where its kind gives its name forms, the forms. */
export interface MentionedItem {
  shownName: string;
  nameForms: NameForms | null;
}

/**
 * How a marked mention shows its item: in the form of its name the mention
 * gives, where the item's kind gives its name forms, else as the item is
 * shown. A mention's form is checked as it is written, so one whose item has
 * forms always gives one of them.
 */
export function mentionedName(item: MentionedItem, form: string | null): string {
  const given = form == null ? null : nameFormOf(form);
  return item.nameForms != null && given != null ? item.nameForms[given] : item.shownName;
}

/** The form a mention the page writes on its own gives an item, as the item's name stands alone: capitalized singular where its kind gives forms, none otherwise. */
export function standingForm(item: MentionedItem): NameForm | null {
  return item.nameForms == null ? null : NameForm.CapitalizedSingular;
}

/** What is wrong with the form a marked mention gives its item, or null: one whose kind gives its name forms gives one of them, any other gives none. */
export function mentionFormProblem(item: MentionedItem, form: string | null): string | null {
  if (item.nameForms == null) return form == null ? null : `${item.shownName} has no forms of its name to give, so its mention gives none after "#".`;
  if (form != null && nameFormOf(form) != null) return null;
  const forms = NAME_FORMS.map((each) => `${each} (${item.nameForms![each]})`).join(", ");
  return `${form == null ? `${item.shownName} is mentioned in one form of its name, which its mention gives` : `"${form}" is no form of a name; ${item.shownName} is mentioned in one form of its name, given`} after "#": ${forms}.`;
}
