import {
  chosenItems,
  type FieldPlace,
  type ItemContent,
  mentionedName,
  mentionsIn,
  type ModuleReader,
  NAME_FORMS,
  type Offer,
  type ReadItem,
  REMOVED_ITEM,
  replaceMentions,
  ScopeLevel,
  textsValue,
  textValue,
} from "workflow";

import { FACT, KIND_OF_LINK, RELATIONSHIP, SET_OF_WORDS, THING } from "./identifiers";
import { THING_NAME_FIELDS } from "./thingNames";
import type { TypeOfValue } from "./typeOfValue";

/** An entry of the model, with where it is held. */
export interface Entry extends ReadItem {
  place: ScopeLevel;
}

/** A thing that a thing holds, and the thing it holds it from: itself, or a thing it is a kind of. */
export interface Held {
  entry: Entry;
  from: string;
}

/** A relationship a thing holds, the thing it holds it from, and the thing at its other side. */
export interface HeldRelationship extends Held {
  other: string;
}

/** The one item an items field of an entry chooses, or null. */
export function chosenOne(content: ItemContent, field: string): string | null {
  return chosenItems(content[field])[0] ?? null;
}

/** A name as names are compared: letters of either case counting as the same. */
export function sameName(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/**
 * Every name an entry of a kind goes by, as names are compared: a thing's
 * name in each of its forms, which may be written alike, and any other
 * entry's one name. Two entries share a name when they share any of them.
 */
export function comparedNames(kind: string, content: ItemContent): ReadonlySet<string> {
  const fields = kind === THING ? NAME_FORMS.map((form) => THING_NAME_FIELDS[form]) : ["name"];
  return new Set(fields.map((field) => sameName(textValue(content[field]))).filter((name) => name !== ""));
}

/** One name two entries both go by, as `comparedNames` compares them; null for none. */
export function sharedName(kind: string, one: ItemContent, other: ItemContent): string | null {
  const others = comparedNames(kind, other);
  return [...comparedNames(kind, one)].find((name) => others.has(name)) ?? null;
}

/** How the page names an entry an items field of another entry has not chosen. */
export const NONE_CHOSEN = "none chosen";

/** How many of a thing, as a relationship reads it, such as "any number of Book". */
export function counted(count: string, thing: string): string {
  return count === "any number" ? `any number of ${thing}` : `${count} ${thing}`;
}

/** The things at the two sides of a relationship, the first side's first. */
export function sidesOf(relationship: { content: ItemContent }): [string | null, string | null] {
  return [chosenOne(relationship.content, "first"), chosenOne(relationship.content, "second")];
}

/**
 * The model one module sees, or the product-wide model at the product
 * level: its own entries and, for a module, the product-wide entries.
 * Every rule of the model reads it here, the same way for every kind, every
 * view and every agent.
 */
export class ModelReading {
  /** Where the model is held: a module's own model, or the product-wide model. */
  readonly level: ScopeLevel;
  /** The product level's reader, for a module's model. */
  readonly productLevel: ModuleReader | null;

  constructor(readonly own: ModuleReader) {
    this.level = own.level;
    this.productLevel = own.level === ScopeLevel.Module ? own.productLevel : null;
  }

  private placed(item: ReadItem, place: ScopeLevel): Entry {
    const { id, kind, code, content, references } = item;
    return {
      id,
      kind,
      code,
      content,
      references,
      get text() {
        return item.text;
      },
      get shownName() {
        return item.shownName;
      },
      get nameForms() {
        return item.nameForms;
      },
      place,
    };
  }

  /** The entries of a kind this model sees, none removed: its own, then the product-wide ones. */
  entriesOf(kind: string): Entry[] {
    return [
      ...this.own.itemsOf(kind).map((item) => this.placed(item, this.level)),
      ...(this.productLevel?.itemsOf(kind).map((item) => this.placed(item, ScopeLevel.Product)) ?? []),
    ];
  }

  /** An entry this model sees, whatever its phase; null for one it does not see. */
  entry(id: string): Entry | null {
    const own = this.own.item(id);
    if (own != null) return this.placed(own, this.level);
    const product = this.productLevel?.item(id) ?? null;
    return product == null ? null : this.placed(product, ScopeLevel.Product);
  }

  /**
   * Whether what an entry speaks of is only product-wide entries, at least
   * one, for a module's model: entries the product level holds, or those
   * of `leaving`, which leave the module for the product level. A side or
   * a thing not chosen is not one.
   */
  speaksOnlyOfProductWide(spokenOf: readonly (string | null)[], leaving: ReadonlySet<string> = new Set()): boolean {
    return spokenOf.length > 0 && spokenOf.every((id) => id != null && (leaving.has(id) || this.productLevel?.item(id) != null));
  }

  /** The name an entry is shown by, as the page shows it in place of its code; "a removed item" for one this model does not see, and "none chosen" for none. */
  nameOf(id: string | null): string {
    if (id == null) return NONE_CHOSEN;
    return this.entry(id)?.shownName ?? REMOVED_ITEM;
  }

  /** A text with each marked mention as it shows the entry it marks: by its name, in the form the mention gives. */
  readable(text: string): string {
    return replaceMentions(text, ({ itemId, form }) => {
      const entry = this.entry(itemId);
      return entry == null ? REMOVED_ITEM : mentionedName(entry, form);
    });
  }

  /** The things and facts a domain rule's text mentions that this model sees, each once. */
  mentionedBy(rule: { content: ItemContent }): Entry[] {
    const ids = [...new Set(mentionsIn(textValue(rule.content.text)).map(({ itemId }) => itemId))];
    return ids.flatMap((id) => {
      const entry = this.entry(id);
      return entry != null && (entry.kind === THING || entry.kind === FACT) ? [entry] : [];
    });
  }

  /** The thing a thing is a kind of, by the first kind-of link making it one; null for none. */
  parentOf(thing: string): string | null {
    const link = this.entriesOf(KIND_OF_LINK).find(({ content }) => chosenOne(content, "kind") === thing);
    return link == null ? null : chosenOne(link.content, "of");
  }

  /** The things a thing is a kind of, directly first, then further up; a chain that comes back stops before it repeats. */
  ancestorsOf(thing: string): string[] {
    const found: string[] = [];
    for (let parent = this.parentOf(thing); parent != null && parent !== thing && !found.includes(parent); parent = this.parentOf(parent)) found.push(parent);
    return found;
  }

  /** A thing's own facts. */
  factsOf(thing: string): Entry[] {
    return this.entriesOf(FACT).filter(({ content }) => chosenOne(content, "thing") === thing);
  }

  /** Every fact a thing holds: its own, then those of each thing it is a kind of, directly first. */
  heldFacts(thing: string): Held[] {
    return [thing, ...this.ancestorsOf(thing)].flatMap((from) => this.factsOf(from).map((entry) => ({ entry, from })));
  }

  /** A thing's own relationships, each with the thing at its other side; a relationship of a thing with itself once. */
  relationshipsOf(thing: string): { entry: Entry; other: string }[] {
    return this.entriesOf(RELATIONSHIP).flatMap((entry) => {
      const [first, second] = sidesOf(entry);
      if (first === thing) return second == null ? [] : [{ entry, other: second }];
      if (second === thing) return first == null ? [] : [{ entry, other: first }];
      return [];
    });
  }

  /** Every relationship a thing holds: its own, then those of each thing it is a kind of, directly first. */
  heldRelationships(thing: string): HeldRelationship[] {
    return [thing, ...this.ancestorsOf(thing)].flatMap((from) => this.relationshipsOf(from).map(({ entry, other }) => ({ entry, other, from })));
  }

  /**
   * The entries of a kind a module's entry may choose: its own, and the
   * product-wide ones no entry of the module shares a name with, since the
   * module takes such a name to mean its own.
   */
  offered(kind: string): string[] {
    const own = this.own.itemsOf(kind);
    const ownNames = new Set(own.flatMap(({ content }) => [...comparedNames(kind, content)]));
    const product = this.productLevel?.itemsOf(kind).filter(({ content }) => ![...comparedNames(kind, content)].some((name) => ownNames.has(name))) ?? [];
    return [...own, ...product].map(({ id }) => id);
  }

  /** A type of value as the page reads it: a kind of value, or the name of a set of words; "none chosen" for none. */
  typeName(type: TypeOfValue | null): string {
    if (type == null) return NONE_CHOSEN;
    return "value" in type ? type.value : this.nameOf(type.words);
  }

  /** The words of a set of words. */
  wordsOf(set: { content: ItemContent }): readonly string[] {
    return textsValue(set.content.words);
  }

  /** The things of this model, its own then the product-wide ones. */
  get things(): Entry[] {
    return this.entriesOf(THING);
  }

  /** The sets of words of this model, its own then the product-wide ones. */
  get setsOfWords(): Entry[] {
    return this.entriesOf(SET_OF_WORDS);
  }
}

/** The entries of a kind of the model an items field offers where it sits, as `ModelReading.offered` gives them, named `label` in its rule. */
export function offeredOf(kind: string, label: string): (place: FieldPlace) => Offer {
  return (place) => {
    const model = new ModelReading(place.module);
    return {
      values: model.offered(kind),
      rule:
        model.level === ScopeLevel.Module
          ? `a ${label} of this module, or a product-wide one that no ${label} of this module shares a name with.`
          : `a product-wide ${label}.`,
    };
  };
}
