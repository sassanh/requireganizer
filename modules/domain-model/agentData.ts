import type { AgentInterfaceAddition, AgentReading } from "delegation/interface/tools";
import type { Store } from "store";
import { textsValue, textValue } from "workflow";

import { DOMAIN_RULE, FACT, KIND_OF_LINK, type Level, RELATIONSHIP, SET_OF_WORDS, THING, WORDS_VALUE } from "./identifiers";
import { chosenOne, type Entry, ModelReading } from "./model";
import { modelLevelOf } from "./registers";

/** The model a store holds or sees, at its level; null for a store without a model register. */
function readingOf(store: Store): ModelReading | null {
  const level = modelLevelOf(store.workflow);
  return level == null ? null : new ModelReading(store.reader, level);
}

/** Where an entry is held, as an agent reads it: the product level, null while the project has none, or the module read, each as agents name scopes. */
function placeName(place: Level, reading: AgentReading): AgentReading["productLevel"] {
  return place === "product" ? reading.productLevel : reading.scope;
}

/** A thing's or a fact's definition, as an agent reads it with an item mentioning it. */
function definitionOf(model: ModelReading, entry: Entry, reading: AgentReading): Record<string, unknown> {
  const common = { item: reading.fingerprints.nameOf(entry.id), kind: entry.kind, name: model.nameOf(entry.id), sentence: textValue(entry.content.description), place: placeName(entry.place, reading) };
  if (entry.kind !== FACT) return common;
  return { ...common, thing: model.nameOf(chosenOne(entry.content, "thing") ?? ""), kindOfValue: model.kindOfValueOf(entry) };
}

/** The definitions of the things and facts an item's text mentions, as an agent reads them with the item; null for none. */
function mentionedDefinitions(store: Store, itemId: string, reading: AgentReading): unknown {
  const model = readingOf(store);
  const located = store.locate(itemId);
  if (model == null || located == null) return null;
  const definitions = store.workflow.mentionedItems(located.item.kind, located.item.content).flatMap((id) => {
    const entry = model.entry(id);
    return entry != null && (entry.kind === THING || entry.kind === FACT) ? [definitionOf(model, entry, reading)] : [];
  });
  return definitions.length === 0 ? null : definitions;
}

/** Each entry of a kind the model sees, as an agent reads it: named, where it is held, whether it is approved, and its parts. */
function entriesAsData(store: Store, model: ModelReading, kind: string, reading: AgentReading, parts: (entry: Entry) => Record<string, unknown>): Record<string, unknown>[] {
  return model.entriesOf(kind).map((entry) => ({
    item: reading.fingerprints.nameOf(entry.id),
    place: placeName(entry.place, reading),
    approved: store.namedItem(entry.id)?.approved === true,
    ...parts(entry),
  }));
}

/** The model as data: the product-wide model, or the model a module sees, its own entries and the product-wide ones. */
function modelAsData(store: Store, productWide: boolean, reading: AgentReading): Record<string, unknown> {
  const seen = readingOf(store);
  if (seen == null) return { problem: "This module has no domain model." };
  const model = productWide && seen.level === "module" ? (seen.productLevel == null ? null : new ModelReading(seen.productLevel, "product")) : seen;
  if (model == null) return { model: placeName("product", reading), things: [], facts: [], setsOfWords: [], relationships: [], kindOfLinks: [], domainRules: [] };
  const named = (id: string | null) => (id == null ? null : reading.fingerprints.nameOf(id));
  const side = (entry: Entry, thing: string, count: string) => ({ thing: named(chosenOne(entry.content, thing)), howMany: textValue(entry.content[count]) });
  return {
    model: placeName(model.level, reading),
    things: entriesAsData(store, model, THING, reading, (entry) => ({ name: textValue(entry.content.name), sentence: textValue(entry.content.description) })),
    facts: entriesAsData(store, model, FACT, reading, (entry) => ({
      thing: named(chosenOne(entry.content, "thing")),
      name: textValue(entry.content.name),
      sentence: textValue(entry.content.description),
      kindOfValue: textValue(entry.content.value) === WORDS_VALUE ? { setOfWords: named(chosenOne(entry.content, "words")) } : textValue(entry.content.value),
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
          "Read the domain model as structured data, every entry, and every entry an entry names, with its code and fingerprint, where it is held (place: the id of the product level or of the module, with the module's name, null for the product level), and whether it is approved: things with their name and sentence; facts with their thing, name, sentence and kind of value (a kind of value, or a set of words); sets of words with their words; relationships with their name and, for each side, its thing and how many of that thing each thing of the other side is related to; kind-of links with the thing and the thing it is a kind of; and domain rules with their text and the things and facts they mention. Left out, productWide reads the model the module sees: its own entries and the product-wide ones; true reads the whole product's model alone. Pass scope to read another module's or the product level's.",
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
