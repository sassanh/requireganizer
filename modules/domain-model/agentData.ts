import type { AgentInterfaceAddition, AgentReading } from "delegation/interface/tools";
import type { Store } from "store";
import { type ModuleReader, ScopeLevel, textsValue, textValue } from "workflow";

import { DOMAIN_RULE, FACT, KIND_OF_LINK, RELATIONSHIP, SET_OF_WORDS, THING } from "./identifiers";
import { chosenOne, type Entry, ModelReading } from "./model";
import { typeNameIn, type TypeOfValue, typeOfValue, writtenType } from "./typeOfValue";

/** The scope whose model holds an entry, as agents name scopes: the product level, null while the project has none, or a module. */
function placeName(scope: ModuleReader, reading: AgentReading): AgentReading["productLevel"] {
  if (scope.level === ScopeLevel.Product) return reading.productLevel;
  return (scope.id == null ? null : reading.scopeNamed(scope.id)) ?? reading.scope;
}

/** A thing's or a fact's definition, as an agent reads it with an item mentioning it: a thing with the forms of its name a mention gives. */
function definitionOf(model: ModelReading, entry: Entry, reading: AgentReading): Record<string, unknown> {
  const common = { item: reading.fingerprints.nameOf(entry.id), kind: entry.kind, name: model.nameOf(entry.id), sentence: textValue(entry.content.description), place: placeName(entry.scope, reading) };
  if (entry.kind === THING) return { ...common, forms: entry.nameForms };
  if (entry.kind !== FACT) return common;
  const thing = chosenOne(entry.content, "thing");
  return { ...common, thing: thing == null ? null : model.nameOf(thing), type: typeNameIn(model, entry.content) };
}

/** The definitions of the things and facts an item's text mentions, as an agent reads them with the item; null for none. */
function mentionedDefinitions(store: Store, itemId: string, reading: AgentReading): unknown {
  const model = new ModelReading(store.reader);
  const located = store.locate(itemId);
  if (located == null) return null;
  const definitions = store.workflow.mentionedItems(located.item.kind, located.item.content).flatMap((id) => {
    const entry = model.entry(id);
    return entry != null && (entry.kind === THING || entry.kind === FACT) ? [definitionOf(model, entry, reading)] : [];
  });
  return definitions.length === 0 ? null : definitions;
}

/** Each entry of a kind the model reads, as an agent reads it: named, where it is held, whether it is approved, and its parts. */
function entriesAsData(store: Store, model: ModelReading, kind: string, reading: AgentReading, parts: (entry: Entry) => Record<string, unknown>): Record<string, unknown>[] {
  return model.entriesOf(kind).map((entry) => ({
    item: reading.fingerprints.nameOf(entry.id),
    place: placeName(entry.scope, reading),
    approved: store.namedItem(entry.id)?.approved === true,
    ...parts(entry),
  }));
}

/** The model as data: the product-wide model, or a module's own model with the entries its items may depend on. */
function modelAsData(store: Store, productWide: boolean, reading: AgentReading): Record<string, unknown> {
  // The product-wide model is the one the project's product level holds; a project without modules has none.
  const read = productWide ? store.reader.productLevel : store.reader;
  if (read == null) return { model: reading.productLevel, things: [], facts: [], setsOfWords: [], relationships: [], kindOfLinks: [], domainRules: [] };
  const model = new ModelReading(read);
  const named = (id: string | null) => (id == null ? null : reading.fingerprints.nameOf(id));
  const typeView = (type: TypeOfValue | null) => (type == null || "value" in type ? type : { words: named(type.words) });
  const side = (entry: Entry, thing: string, count: string) => ({ thing: named(chosenOne(entry.content, thing)), howMany: textValue(entry.content[count]) });
  return {
    model: placeName(model.own, reading),
    things: entriesAsData(store, model, THING, reading, (entry) => ({ name: textValue(entry.content.name), forms: entry.nameForms, sentence: textValue(entry.content.description) })),
    facts: entriesAsData(store, model, FACT, reading, (entry) => ({
      thing: named(chosenOne(entry.content, "thing")),
      name: textValue(entry.content.name),
      sentence: textValue(entry.content.description),
      type: typeView(typeOfValue(writtenType(entry.content))),
    })),
    setsOfWords: entriesAsData(store, model, SET_OF_WORDS, reading, (entry) => ({ name: textValue(entry.content.name), sentence: textValue(entry.content.description), words: textsValue(entry.content.words) })),
    relationships: entriesAsData(store, model, RELATIONSHIP, reading, (entry) => ({
      name: textValue(entry.content.name),
      first: side(entry, "first", "firstCount"),
      second: side(entry, "second", "secondCount"),
    })),
    kindOfLinks: entriesAsData(store, model, KIND_OF_LINK, reading, (entry) => ({ thing: named(chosenOne(entry.content, "kind")), kindOf: named(chosenOne(entry.content, "of")) })),
    domainRules: entriesAsData(store, model, DOMAIN_RULE, reading, (entry) => ({
      text: model.readable(textValue(entry.content.text)),
      mentions: model.mentionedBy(entry).map(({ id }) => named(id)),
    })),
  };
}

/** What Domain model gives agents: the definitions of what each item mentions, and the model as data. */
export const DOMAIN_MODEL_AGENT_ADDITION: AgentInterfaceAddition = {
  itemDetails: { key: "mentionedDefinitions", of: (store, itemId, reading) => mentionedDefinitions(store, itemId, reading) },
  readTools: [
    {
      description: {
        name: "get_domain_model",
        description:
          "Read the domain model as structured data, every entry, and every entry an entry names, with its code and fingerprint, where it is held (place: the id of the product level or of the module, with the module's name, null for the product level), and whether it is approved: things with their name, its forms, each by the form a marked mention gives after \"#\", and their sentence; facts with their thing, name, sentence and type, as their fields write it: {\"value\": a kind of value} or {\"words\": a set of words}; sets of words with their words; relationships with their name and, for each side, its thing and how many of that thing each thing of the other side is related to; kind-of links with the thing and the thing it is a kind of; and domain rules with their text and the things and facts they mention. Left out, productWide reads the module's own model together with the entries its items may depend on: the product-wide ones and those of each module whose items its items may depend on; true reads the whole product's model alone.",
        inputSchema: {
          type: "object",
          properties: { productWide: { type: "boolean", description: "True to read the whole product's model alone." } },
          additionalProperties: false,
        },
      },
      run: (store, args, reading) => JSON.stringify(modelAsData(store, args.productWide === true, reading)),
    },
  ],
};
