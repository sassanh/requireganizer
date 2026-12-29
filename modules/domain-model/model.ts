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

/** An entry of the model, with the scope whose model holds it. */
export interface Entry extends ReadItem {
  scope: ModuleReader;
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
 * The model a scope's entries may depend on: at the product level, the
 * product-wide model; for a module, its own model, the product-wide model
 * and the own model of each module whose items its items may depend on.
 * Every rule of the model reads it here, the same way for every kind, every
 * view and every agent.
 */
export class ModelReading {
  /** Where the model is held: a module's own model, or the product-wide model. */
  readonly level: ScopeLevel;
  /** The scopes whose models this one reads: its own first, then, for a module, the product level and each module its items may depend on. */
  readonly scopes: readonly ModuleReader[];

  constructor(readonly own: ModuleReader) {
    this.level = own.level;
    if (own.level !== ScopeLevel.Module) {
      this.scopes = [own];
    } else {
      const productLevel = own.productLevel;
      this.scopes = [own, ...(productLevel == null ? [] : [productLevel]), ...own.modules.filter((module) => !Object.is(module, own) && own.dependsOn(module))];
    }
  }

  private placed(item: ReadItem, scope: ModuleReader): Entry {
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
      scope,
    };
  }

  /** The entries of a kind this model reads, none removed: its own first, then those of each other scope it reads. */
  entriesOf(kind: string): Entry[] {
    return this.scopes.flatMap((scope) => scope.itemsOf(kind).map((item) => this.placed(item, scope)));
  }

  /** An entry this model reads, whatever its phase; null for one it does not read. */
  entry(id: string): Entry | null {
    for (const scope of this.scopes) {
      const item = scope.item(id);
      if (item != null) return this.placed(item, scope);
    }
    return null;
  }

  /** Whether an entry is held in this model's own scope. */
  isOwn(entry: Entry): boolean {
    return Object.is(entry.scope, this.own);
  }

  /**
   * Whether what an entry speaks of holds at least one entry of this
   * model's own scope, other than those of `leaving`, which leave it. A
   * side or a thing not chosen is none.
   */
  speaksOfOwn(spokenOf: readonly (string | null)[], leaving: ReadonlySet<string> = new Set()): boolean {
    return spokenOf.some((id) => id != null && !leaving.has(id) && this.own.item(id) != null);
  }

  /** The name an entry is shown by, as the page shows it in place of its code, one this model does not read included, such as one of an archived module; "a removed item" for one no longer in the project, and "none chosen" for none. */
  nameOf(id: string | null): string {
    if (id == null) return NONE_CHOSEN;
    return this.own.linked(id)?.shownName ?? REMOVED_ITEM;
  }

  /** A text with each marked mention as it shows the entry it marks: by its name, in the form the mention gives. */
  readable(text: string): string {
    return replaceMentions(text, ({ itemId, form }) => {
      const named = this.own.linked(itemId);
      return named == null ? REMOVED_ITEM : mentionedName(named, form);
    });
  }

  /** The things and facts a domain rule's text mentions that this model reads, each once. */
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

  /** The entries of a kind an entry of this model may choose: each this model reads. */
  offered(kind: string): string[] {
    return this.entriesOf(kind).map(({ id }) => id);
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

  /** The things this model reads, its own first. */
  get things(): Entry[] {
    return this.entriesOf(THING);
  }

  /** The sets of words this model reads, its own first. */
  get setsOfWords(): Entry[] {
    return this.entriesOf(SET_OF_WORDS);
  }
}

/** The entries of a kind an items field offers where it sits, as `ModelReading.offered` gives them, named `label` in its rule. */
export function offeredOf(kind: string, label: string): (place: FieldPlace) => Offer {
  return (place) => {
    const model = new ModelReading(place.module);
    return {
      values: model.offered(kind),
      rule:
        model.level === ScopeLevel.Module
          ? `a ${label} of this module's model, of the product-wide model, or of the model of a module whose items its items may depend on.`
          : `a product-wide ${label}.`,
    };
  };
}
