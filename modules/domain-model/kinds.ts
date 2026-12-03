import type { FieldPlace, ItemContent, ItemKindDefinition, ModuleReader, Offer, ShownParts, TextFieldDefinition } from "workflow";
import { textsValue, textValue } from "workflow";

import { COUNTS, DOMAIN_RULE, FACT, KIND_OF_LINK, KINDS_OF_VALUE, type Level, MODULE_MARK, RELATIONSHIP, SET_OF_WORDS, THING, WORDS_VALUE } from "./identifiers";
import { chosenOne, ModelReading, sameName, sidesOf } from "./model";

const text = (name: string, label: string, description: string): TextFieldDefinition => ({ name, label, description, type: "text", required: true });

const NAME_CASE = "letters of either case count as the same";

/** The model a kind's rule reads, at the level its kinds are defined for. */
const modelAt = (reader: ModuleReader, level: Level) => new ModelReading(reader, level);

/** Where a model is held, as a refusal names it. */
const placeOf = (level: Level) => (level === "module" ? "this module" : "the product");

/** How many of a thing, as a relationship's display reads it, such as "any number of Book". */
function counted(count: string, thing: string): string {
  return count === "any number" ? `any number of ${thing}` : `${count} ${thing}`;
}

/** The things an entry of a module may choose, as its field offers them. */
function offeredOf(kind: string, level: Level, label: string): (place: FieldPlace) => Offer {
  return (place) => ({
    values: modelAt(place.module, level).offered(kind),
    rule:
      level === "module"
        ? `a ${label} of this module, or a product-wide one that no ${label} of this module shares a name with.`
        : `a product-wide ${label}.`,
  });
}

/** The problem of a fact whose name another fact of the same thing has. */
function factNameTaken(model: ModelReading, content: ItemContent, itemId: string): string[] {
  const thing = chosenOne(content, "thing");
  if (thing == null) return [];
  const other = model.factsOf(thing).find(({ id, content: candidate }) => id !== itemId && sameName(textValue(candidate.name)) === sameName(textValue(content.name)));
  return other == null ? [] : [`${model.nameOf(thing)} already has a fact named “${textValue(other.content.name)}”; ${NAME_CASE}.`];
}

/** The problem of a relationship whose name another relationship between the same two things has. */
function relationshipNameTaken(model: ModelReading, content: ItemContent, itemId: string): string[] {
  const pair = (sides: readonly (string | null)[]) => [...sides].sort().join(" ");
  const sides = sidesOf({ content });
  const other = model
    .entriesOf(RELATIONSHIP)
    .find((candidate) => candidate.id !== itemId && pair(sidesOf(candidate)) === pair(sides) && sameName(textValue(candidate.content.name)) === sameName(textValue(content.name)));
  if (other == null) return [];
  const [first, second] = sides.map((side) => model.nameOf(side ?? ""));
  return [`${first} and ${second} already have a relationship named “${textValue(other.content.name)}”; ${NAME_CASE}.`];
}

/** The problem of a name that another entry of the same kind, held in the same place, has. */
function nameTaken(reader: ModuleReader, kind: string, label: string, content: ItemContent, itemId: string, level: Level): string[] {
  const name = sameName(textValue(content.name));
  const other = reader.itemsOf(kind).find((candidate) => candidate.id !== itemId && sameName(textValue(candidate.content.name)) === name);
  return other == null ? [] : [`Another ${label} of ${placeOf(level)} is named “${textValue(other.content.name)}”; ${NAME_CASE}.`];
}

/** The problem of an entry that speaks only of product-wide things, written in a module. */
function belongsToProduct(level: Level, model: ModelReading, spokenOf: readonly string[], what: string): string[] {
  if (level !== "module" || spokenOf.length === 0 || spokenOf.some((id) => model.isOwn(id))) return [];
  return [`${what} that speaks only of product-wide things is held in the product-wide model: write it at the product level.`];
}

/** The six kinds of entry of a model, as a module's own model or the product-wide model holds them. */
export function modelKinds(level: Level): ItemKindDefinition[] {
  const mark = level === "module" ? { mark: MODULE_MARK } : {};
  const model = (parts: ShownParts) => modelAt(parts.module, level);
  return [
    {
      kind: THING,
      label: "Thing",
      plural: "Things",
      code: "THG",
      question: "Which thing does the product's domain deal with, and what is one such thing?",
      rules: [
        "Its name is the word the domain uses for one such thing.",
        "Its sentence says what one such thing is, not what the product does with it.",
      ],
      fields: [
        text("name", "Name", `The word the domain uses for one such thing; no other thing of ${placeOf(level)} has it.`),
        text("description", "Sentence", "One sentence saying what one such thing is."),
      ],
      check: (content, reader, itemId) => nameTaken(reader, THING, "thing", content, itemId, level),
      display: (parts) => `${parts.text("name")}: ${parts.text("description")}`,
      names: { shownBy: (parts) => parts.text("name"), foundBy: (parts) => [parts.text("name")] },
      mentionableInItemText: true,
      ...mark,
    },
    {
      kind: FACT,
      label: "Fact",
      plural: "Facts",
      code: "FCT",
      question: "Which fact does a thing hold, what kind of value does it take, and what is it?",
      rules: [
        "Each thing holding the fact has one value of its kind of value for it.",
        "Its name is the word the domain uses for that value, without the thing's name.",
        "A fact is held where its thing is defined.",
      ],
      fields: [
        { name: "thing", label: "Thing", description: `The thing of ${placeOf(level)} that holds the fact.`, type: "items", of: THING, shows: "name", single: true, required: true },
        text("name", "Name", "The word the domain uses for the fact; no other fact of the same thing has it."),
        text("description", "Sentence", "One sentence saying what the fact is."),
        {
          name: "value",
          label: "Kind of value",
          description: `The kind of value the fact takes: one of ${[...KINDS_OF_VALUE, WORDS_VALUE].join(", ")}.`,
          type: "choice",
          options: [...KINDS_OF_VALUE, WORDS_VALUE],
          required: true,
        },
        {
          name: "words",
          label: "Set of words",
          description: `For a kind of value of ${WORDS_VALUE}, the set of words whose words are its values.`,
          type: "items",
          of: SET_OF_WORDS,
          shows: "name",
          single: true,
          required: false,
          productLevelToo: true,
          offered: offeredOf(SET_OF_WORDS, level, "set of words"),
        },
      ],
      example: { thing: "<THG-01's fingerprint>", name: "due date", description: "The last day the member may keep the book.", value: "date", words: null },
      check: (content, reader, itemId) => {
        const reading = modelAt(reader, level);
        const words = chosenOne(content, "words");
        if (textValue(content.value) === WORDS_VALUE && words == null) return ["Choose the set of words whose words are its values."];
        if (textValue(content.value) !== WORDS_VALUE && words != null) return [`Choose a set of words only for a kind of value of ${WORDS_VALUE}.`];
        return factNameTaken(reading, content, itemId);
      },
      display: (parts) => {
        const reading = model(parts);
        return `${parts.names("thing")[0] ?? "a removed thing"}'s ${parts.text("name")}, ${reading.kindOfValueOf(parts)}: ${parts.text("description")}`;
      },
      names: {
        shownBy: (parts) => `${parts.names("thing")[0] ?? "a removed thing"}'s ${parts.text("name")}`,
        foundBy: (parts) => [parts.text("name"), `${parts.names("thing")[0] ?? ""}'s ${parts.text("name")}`],
      },
      mentionableInItemText: true,
      ...mark,
    },
    {
      kind: SET_OF_WORDS,
      label: "Set of words",
      plural: "Sets of words",
      code: "WRD",
      question: "Which words can a fact's value be, when it can be only one of them?",
      rules: ["Its words are the only values a fact taking it can have, each once."],
      fields: [
        text("name", "Name", `The name of the set; no other set of words of ${placeOf(level)} has it.`),
        text("description", "Sentence", "One sentence saying what the set holds."),
        { name: "words", label: "Words", description: "The words a value of the set can be, at least one, each once.", type: "texts", required: true },
      ],
      check: (content, reader, itemId) => {
        const seen = new Map<string, string>();
        for (const word of textsValue(content.words)) {
          const twice = seen.get(sameName(word));
          if (twice != null) return [`It holds “${twice}” and “${word}”, one word twice; ${NAME_CASE}.`];
          seen.set(sameName(word), word);
        }
        return nameTaken(reader, SET_OF_WORDS, "set of words", content, itemId, level);
      },
      display: (parts) => `${parts.text("name")}: ${parts.text("description")} Its words: ${textsValue(parts.content.words).join(", ")}.`,
      names: { shownBy: (parts) => parts.text("name"), foundBy: (parts) => [parts.text("name")] },
      ...mark,
    },
    {
      kind: RELATIONSHIP,
      label: "Relationship",
      plural: "Relationships",
      code: "REL",
      question: "How are two things, or a thing and itself, related, and how many of each is each thing of the other related to?",
      rules: [
        "Its name says what the relationship means, such as a member borrowing a book.",
        "For each side, it says how many of that side's thing each thing of the other side is related to.",
        "A relationship is held in the module whose thing it relates, or in the product-wide model when it relates only product-wide things.",
      ],
      fields: [
        text("name", "Name", "What the relationship means; no other relationship between the same two things has it."),
        { name: "first", label: "Thing", description: "The thing at one side.", type: "items", of: THING, shows: "name", single: true, required: true, productLevelToo: true, offered: offeredOf(THING, level, "thing") },
        { name: "firstCount", label: "How many of it", description: "How many of this side's thing each thing of the other side is related to.", type: "choice", options: COUNTS, required: true },
        { name: "second", label: "Other thing", description: "The thing at the other side; the same thing for a thing related to itself.", type: "items", of: THING, shows: "name", single: true, required: true, productLevelToo: true, offered: offeredOf(THING, level, "thing") },
        { name: "secondCount", label: "How many of the other thing", description: "How many of the other side's thing each thing of this side is related to.", type: "choice", options: COUNTS, required: true },
      ],
      example: { name: "borrows", first: "<THG-01's fingerprint>", firstCount: "exactly one", second: "<THG-02's fingerprint>", secondCount: "any number" },
      check: (content, reader, itemId) => {
        const reading = modelAt(reader, level);
        const sides = [...new Set(sidesOf({ content }).filter((side): side is string => side != null))];
        const misplaced = belongsToProduct(level, reading, sides, "A relationship");
        return misplaced.length > 0 ? misplaced : relationshipNameTaken(reading, content, itemId);
      },
      display: (parts) => {
        const [first, second] = [parts.names("first")[0] ?? "a removed thing", parts.names("second")[0] ?? "a removed thing"];
        return `${parts.text("name")}: each ${second} is related to ${counted(parts.text("firstCount"), first)}, and each ${first} to ${counted(parts.text("secondCount"), second)}`;
      },
      names: { shownBy: (parts) => parts.text("name"), foundBy: (parts) => [parts.text("name")] },
      ...mark,
    },
    {
      kind: KIND_OF_LINK,
      label: "Kind-of link",
      plural: "Kind-of links",
      code: "KND",
      question: "Which thing is a kind of another, holding every fact and relationship the other holds?",
      rules: [
        "A thing is a kind of one other thing at most, and never, through the things it is a kind of, a kind of itself.",
        "A product-wide thing is never a kind of a module's thing.",
      ],
      fields: [
        { name: "kind", label: "Thing", description: `The thing of ${placeOf(level)} that is a kind of the other.`, type: "items", of: THING, shows: "name", single: true, required: true },
        { name: "of", label: "Kind of", description: "The thing it is a kind of.", type: "items", of: THING, shows: "name", single: true, required: true, productLevelToo: true, offered: offeredOf(THING, level, "thing") },
      ],
      example: { kind: "<THG-03's fingerprint>", of: "<THG-02's fingerprint>" },
      check: (content, reader, itemId) => {
        const reading = modelAt(reader, level);
        const [kind, of] = [chosenOne(content, "kind"), chosenOne(content, "of")];
        if (kind == null || of == null) return [];
        if (kind === of) return [`${reading.nameOf(kind)} cannot be a kind of itself.`];
        const other = reading.entriesOf(KIND_OF_LINK).find((link) => link.id !== itemId && chosenOne(link.content, "kind") === kind);
        if (other != null) return [`${reading.nameOf(kind)} is already a kind of ${reading.nameOf(chosenOne(other.content, "of") ?? "")}; a thing is a kind of one other thing at most.`];
        const seen = new Set<string>();
        for (let parent: string | null = of; parent != null && !seen.has(parent); parent = reading.parentOf(parent)) {
          if (parent === kind) return [`This would make ${reading.nameOf(kind)}, through the things it is a kind of, a kind of itself.`];
          seen.add(parent);
        }
        return [];
      },
      display: (parts) => `${parts.names("kind")[0] ?? "a removed thing"} is a kind of ${parts.names("of")[0] ?? "a removed thing"}`,
      names: { shownBy: (parts) => `${parts.names("kind")[0] ?? "a removed thing"} is a kind of ${parts.names("of")[0] ?? "a removed thing"}`, foundBy: () => [] },
      ...mark,
    },
    {
      kind: DOMAIN_RULE,
      label: "Domain rule",
      plural: "Domain rules",
      code: "DRU",
      question: "What must always hold among things and their facts?",
      rules: [
        "It states what holds at all times, not what the product does.",
        "It marks each thing and fact it speaks of as mentioned.",
        "A domain rule is held in the module whose thing or fact it mentions, or in the product-wide model when it mentions only product-wide ones.",
      ],
      fields: [text("text", "Rule", 'What must always hold, with each thing and fact it speaks of marked as mentioned: type "#" to mention one.')],
      check: (content, reader) => {
        const reading = modelAt(reader, level);
        const mentioned = reading.mentionedBy({ content });
        if (mentioned.length === 0) return ["A domain rule mentions at least one thing or fact: mark each it speaks of as mentioned."];
        return belongsToProduct(level, reading, mentioned.map(({ id }) => id), "A domain rule");
      },
      display: (parts) => parts.text("text"),
      names: { shownBy: (parts) => model(parts).readable(parts.text("text")), foundBy: () => [] },
      ...mark,
    },
  ];
}
