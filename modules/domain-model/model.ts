import { chosenItems, type ItemContent, mentionsIn, type ModuleReader, type ReadItem, replaceMentions, textsValue, textValue } from "workflow";

import { DOMAIN_RULE, FACT, KIND_OF_LINK, type Level, MODULE_MARK, RELATIONSHIP, SET_OF_WORDS, THING, WORDS_VALUE } from "./identifiers";

/** An entry of the model, with where it is held. */
export interface Entry extends ReadItem {
  place: Level;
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
  /** The product level's reader, for a module's model. */
  readonly productLevel: ModuleReader | null;

  constructor(
    readonly own: ModuleReader,
    readonly level: Level,
  ) {
    this.productLevel = level === "module" ? own.productLevel : null;
  }

  private placed(item: ReadItem, place: Level): Entry {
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
      place,
    };
  }

  /** The entries of a kind this model sees, neither proposed for removal nor removed: its own, then the product-wide ones. */
  entriesOf(kind: string): Entry[] {
    return [
      ...this.own.itemsOf(kind).map((item) => this.placed(item, this.level)),
      ...(this.productLevel?.itemsOf(kind).map((item) => this.placed(item, "product")) ?? []),
    ];
  }

  /** An entry this model sees, whatever its phase; null for one it does not see. */
  entry(id: string): Entry | null {
    const own = this.own.item(id);
    if (own != null) return this.placed(own, this.level);
    const product = this.productLevel?.item(id) ?? null;
    return product == null ? null : this.placed(product, "product");
  }

  /** Whether an entry is the model's own: of the module, for a module's model. */
  isOwn(id: string): boolean {
    return this.own.item(id) != null;
  }

  /** The name an entry of any kind is shown by, as the page shows it in place of its code. */
  nameOf(id: string): string {
    const entry = this.entry(id);
    if (entry == null) return "a removed entry";
    const name = textValue(entry.content.name);
    switch (entry.kind) {
      case FACT: {
        const thing = chosenOne(entry.content, "thing");
        return `${thing == null ? "a removed thing" : this.nameOf(thing)}'s ${name}`;
      }
      case KIND_OF_LINK: {
        const [kind, of] = [chosenOne(entry.content, "kind"), chosenOne(entry.content, "of")];
        return `${kind == null ? "a removed thing" : this.nameOf(kind)} is a kind of ${of == null ? "a removed thing" : this.nameOf(of)}`;
      }
      case DOMAIN_RULE:
        return this.readable(textValue(entry.content.text));
      default:
        return name;
    }
  }

  /** A text with each marked mention as the entry it marks is shown: by its name, after the mark of a module's own entry. */
  readable(text: string): string {
    return replaceMentions(text, ({ itemId }) => {
      const entry = this.entry(itemId);
      if (entry == null) return "a removed entry";
      return entry.place === "module" ? `${MODULE_MARK} ${this.nameOf(itemId)}` : this.nameOf(itemId);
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
    const ownNames = new Set(own.map(({ content }) => sameName(textValue(content.name))));
    const product = this.productLevel?.itemsOf(kind).filter(({ content }) => !ownNames.has(sameName(textValue(content.name)))) ?? [];
    return [...own, ...product].map(({ id }) => id);
  }

  /** A fact's kind of value as the page reads it: a kind of value, or the name of its set of words. */
  kindOfValueOf(fact: { content: ItemContent }): string {
    const value = textValue(fact.content.value);
    if (value !== WORDS_VALUE) return value;
    const words = chosenOne(fact.content, "words");
    return words == null ? "a set of words" : this.nameOf(words);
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
