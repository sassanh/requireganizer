import type { FingerprintIndex } from "delegation/interface/fingerprintIndex";
import type { AgentInterfaceAddition } from "delegation/interface/tools";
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

/** Where an entry is held, as an agent reads it: "product" or the module's name. */
function placeName(place: Level, moduleName: string | null): string {
  return place === "product" ? "product" : (moduleName ?? "module");
}

/** A thing's or a fact's definition, as an agent reads it with an item mentioning it. */
function definitionOf(fingerprints: FingerprintIndex, model: ModelReading, entry: Entry, moduleName: string | null): Record<string, unknown> {
  const common = { item: fingerprints.nameOf(entry.id), kind: entry.kind, name: model.nameOf(entry.id), sentence: textValue(entry.content.description), place: placeName(entry.place, moduleName) };
  if (entry.kind !== FACT) return common;
  return { ...common, thing: model.nameOf(chosenOne(entry.content, "thing") ?? ""), kindOfValue: model.kindOfValueOf(entry) };
}

/** The definitions of the things and facts an item's text mentions, as an agent reads them with the item; null for none. */
function mentionedDefinitions(store: Store, itemId: string, fingerprints: FingerprintIndex, moduleName: string | null): unknown {
  const model = readingOf(store);
  const located = store.locate(itemId);
  if (model == null || located == null) return null;
  const definitions = store.workflow.mentionedItems(located.item.kind, located.item.content).flatMap((id) => {
    const entry = model.entry(id);
    return entry != null && (entry.kind === THING || entry.kind === FACT) ? [definitionOf(fingerprints, model, entry, moduleName)] : [];
  });
  return definitions.length === 0 ? null : definitions;
}

/** Each entry of a kind the model sees, as an agent reads it: named, where it is held, whether it is approved, and its parts. */
function entriesAsData(store: Store, fingerprints: FingerprintIndex, model: ModelReading, kind: string, moduleName: string | null, parts: (entry: Entry) => Record<string, unknown>): Record<string, unknown>[] {
  return model.entriesOf(kind).map((entry) => ({
    item: fingerprints.nameOf(entry.id),
    place: placeName(entry.place, moduleName),
    approved: store.namedItem(entry.id)?.approved === true,
    ...parts(entry),
  }));
}

/** The model as data: the product-wide model, or the model a module sees, its own entries and the product-wide ones. */
function modelAsData(store: Store, fingerprints: FingerprintIndex, productWide: boolean, moduleName: string | null): Record<string, unknown> {
  const seen = readingOf(store);
  if (seen == null) return { problem: "This module has no domain model." };
  const model = productWide && seen.level === "module" ? (seen.productLevel == null ? null : new ModelReading(seen.productLevel, "product")) : seen;
  if (model == null) return { model: "product", things: [], facts: [], setsOfWords: [], relationships: [], kindOfLinks: [], domainRules: [] };
  const named = (id: string | null) => (id == null ? null : fingerprints.nameOf(id));
  const side = (entry: Entry, thing: string, count: string) => ({ thing: named(chosenOne(entry.content, thing)), howMany: textValue(entry.content[count]) });
  return {
    model: model.level === "product" ? "product" : placeName("module", moduleName),
    things: entriesAsData(store, fingerprints, model, THING, moduleName, (entry) => ({ name: textValue(entry.content.name), sentence: textValue(entry.content.description) })),
    facts: entriesAsData(store, fingerprints, model, FACT, moduleName, (entry) => ({
      thing: named(chosenOne(entry.content, "thing")),
      name: textValue(entry.content.name),
      sentence: textValue(entry.content.description),
      kindOfValue: textValue(entry.content.value) === WORDS_VALUE ? { setOfWords: named(chosenOne(entry.content, "words")) } : textValue(entry.content.value),
    })),
    setsOfWords: entriesAsData(store, fingerprints, model, SET_OF_WORDS, moduleName, (entry) => ({ name: textValue(entry.content.name), sentence: textValue(entry.content.description), words: textsValue(entry.content.words) })),
    relationships: entriesAsData(store, fingerprints, model, RELATIONSHIP, moduleName, (entry) => ({
      name: textValue(entry.content.name),
      first: side(entry, "first", "firstCount"),
      second: side(entry, "second", "secondCount"),
    })),
    kindOfLinks: entriesAsData(store, fingerprints, model, KIND_OF_LINK, moduleName, (entry) => ({ thing: named(chosenOne(entry.content, "kind")), kindOf: named(chosenOne(entry.content, "of")) })),
    domainRules: entriesAsData(store, fingerprints, model, DOMAIN_RULE, moduleName, (entry) => ({
      text: model.readable(textValue(entry.content.text)),
      mentions: model.mentionedBy(entry).map(({ id }) => named(id)),
    })),
  };
}

/** What Domain model gives agents: the definitions of what each item mentions, and the model as data. */
export const DOMAIN_MODEL_AGENT_ADDITION: AgentInterfaceAddition = {
  itemDetails: { key: "mentionedDefinitions", of: (store, itemId, { moduleName, fingerprints }) => mentionedDefinitions(store, itemId, fingerprints, moduleName) },
  readTools: [
    {
      description: {
        name: "get_domain_model",
        description:
          "Read the domain model as structured data, every entry, and every entry an entry names, with its code and fingerprint, where it is held (product, or the module's name), and whether it is approved: things with their name and sentence; facts with their thing, name, sentence and kind of value (a kind of value, or a set of words); sets of words with their words; relationships with their name and, for each side, its thing and how many of that thing each thing of the other side is related to; kind-of links with the thing and the thing it is a kind of; and domain rules with their text and the things and facts they mention. Left out, productWide reads the model the module sees: its own entries and the product-wide ones; true reads the whole product's model alone. Pass module to read another module's or the product level's.",
        inputSchema: {
          type: "object",
          properties: { productWide: { type: "boolean", description: "True to read the whole product's model alone." } },
          additionalProperties: false,
        },
      },
      run: (store, args, { moduleName, fingerprints }) => JSON.stringify(modelAsData(store, fingerprints, args.productWide === true, moduleName)),
    },
  ],
};
