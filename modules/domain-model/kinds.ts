import type { ItemContent, ItemKindDefinition, ModuleReader, ShownParts, TextFieldDefinition } from "workflow";
import { NameForm, ScopeLevel, textsValue, textValue } from "workflow";

import { COUNTS, DOMAIN_RULE, FACT, KIND_OF_LINK, RELATIONSHIP, SET_OF_WORDS, THING } from "./identifiers";
import { chosenOne, counted, ModelReading, NONE_CHOSEN, offeredOf, sameName, sharedName, sidesOf } from "./model";
import { lowercaseName, pluralName, THING_NAME_FIELDS, thingNameForms } from "./thingNames";
import { typeField, typeNameIn } from "./typeOfValue";

const text = (name: string, label: string, description: string): TextFieldDefinition => ({ name, label, description, type: "text", required: true });

/** A name an entry is shown or found by: plain words, holding no marked mention. */
const name = (field: string, label: string, description: string): TextFieldDefinition => ({ ...text(field, label, description), plain: true });

const NAME_CASE = "letters of either case count as the same";

/** Where a model is held, as a refusal names it. */
const placeOf = (level: ScopeLevel) => (level === ScopeLevel.Module ? "this module" : "the product");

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
  const [first, second] = sides.map((side) => model.nameOf(side));
  return [`${first} and ${second} already have a relationship named “${textValue(other.content.name)}”; ${NAME_CASE}.`];
}

/** The problem of a name that another entry of the same kind, held in the same place, goes by, as `sharedName` finds it: for a thing, in any form of its name. */
function nameTaken(reader: ModuleReader, kind: string, label: string, content: ItemContent, itemId: string, level: ScopeLevel): string[] {
  for (const candidate of reader.itemsOf(kind)) {
    const shared = candidate.id === itemId ? null : sharedName(kind, content, candidate.content);
    if (shared != null) return [`Another ${label} of ${placeOf(level)}, “${textValue(candidate.content.name)}”, goes by “${shared}”; ${NAME_CASE}.`];
  }
  return [];
}

/** The problem of an entry of a module's model that speaks of none of that module's own things. */
function speaksOfNoOwnThing(model: ModelReading, spokenOf: readonly string[], what: string): string[] {
  if (model.level !== ScopeLevel.Module || model.speaksOfOwn(spokenOf)) return [];
  return [`${what} speaks of none of this module's own things: speak of one of them, or write it in the model of the scope whose things it speaks of.`];
}

/** A kind-of link as the page shows and names it: "Hardcover is a kind of Book". */
function kindOfLinkName(parts: ShownParts): string {
  return `${parts.names("kind")[0] ?? NONE_CHOSEN} is a kind of ${parts.names("of")[0] ?? NONE_CHOSEN}`;
}

/** The six kinds of entry of a model, as a module's own model or the product-wide model holds them. */
export function modelKinds(level: ScopeLevel): ItemKindDefinition[] {
  return [
    {
      kind: THING,
      label: "Thing",
      plural: "Things",
      code: "THG",
      question: "Which thing does the product's domain deal with, and what is one such thing?",
      rules: [
        "Its name is the word the domain uses for one such thing.",
        "It gives its name in four forms, singular and plural, each capitalized as at the start of a sentence and lowercase as inside one; two forms may be written alike, as “Sheep” is in both numbers.",
        "Its sentence says what one such thing is, not what the product does with it.",
      ],
      fields: [
        name("name", "Name", `The word the domain uses for one such thing, capitalized as at the start of a sentence; no other thing of ${placeOf(level)} goes by it in any form.`),
        {
          ...name(THING_NAME_FIELDS[NameForm.LowercaseSingular], "Lowercase name", "The name as it is written inside a sentence, such as “loan” for “Loan”; a word that keeps its capitals, such as “URL”, keeps them."),
          filledFrom: { field: THING_NAME_FIELDS[NameForm.CapitalizedSingular], fill: lowercaseName },
        },
        {
          ...name(THING_NAME_FIELDS[NameForm.CapitalizedPlural], "Plural", "The word the domain uses for more than one such thing, capitalized as the name is."),
          filledFrom: { field: THING_NAME_FIELDS[NameForm.CapitalizedSingular], fill: pluralName },
        },
        {
          ...name(THING_NAME_FIELDS[NameForm.LowercasePlural], "Lowercase plural", "The plural as it is written inside a sentence."),
          filledFrom: { field: THING_NAME_FIELDS[NameForm.CapitalizedPlural], fill: lowercaseName },
        },
        text("description", "Sentence", "One sentence saying what one such thing is."),
      ],
      example: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "One book lent to one member, from the day the member borrows it until they return it." },
      check: (content, reader, itemId) => nameTaken(reader, THING, "thing", content, itemId, level),
      display: (parts) => `${parts.text("name")}: ${parts.text("description")}`,
      names: { shownBy: (parts) => parts.text("name"), foundBy: (parts) => Object.values(thingNameForms(parts)), forms: thingNameForms },
      mentionableInItemText: true,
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
        name("name", "Name", "The word the domain uses for the fact; no other fact of the same thing has it."),
        text("description", "Sentence", "One sentence saying what the fact is."),
        typeField("The kind of value the fact takes: a kind of value, or a set of words whose words are its values."),
      ],
      example: { thing: "<THG-01's fingerprint>", name: "due date", description: "The last day the member may keep the book.", type: { value: "date" } },
      check: (content, reader, itemId) => factNameTaken(new ModelReading(reader), content, itemId),
      display: (parts) =>
        `${parts.names("thing")[0] ?? NONE_CHOSEN}'s ${parts.text("name")}, ${typeNameIn(new ModelReading(parts.module), parts.content)}: ${parts.text("description")}`,
      names: {
        shownBy: (parts) => `${parts.names("thing")[0] ?? NONE_CHOSEN}'s ${parts.text("name")}`,
        foundBy: (parts) => [parts.text("name"), `${parts.names("thing")[0] ?? ""}'s ${parts.text("name")}`],
      },
      mentionableInItemText: true,
    },
    {
      kind: SET_OF_WORDS,
      label: "Set of words",
      plural: "Sets of words",
      code: "WRD",
      question: "Which words can a fact's value be, when it can be only one of them?",
      rules: ["Its words are the only values a fact taking it can have, each once."],
      fields: [
        name("name", "Name", `The name of the set; no other set of words of ${placeOf(level)} has it.`),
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
        "In a module's model, it relates at least one thing of that module.",
      ],
      fields: [
        name("name", "Name", "What the relationship means; no other relationship between the same two things has it."),
        { name: "first", label: "Thing", description: "The thing at one side.", type: "items", of: THING, shows: "name", single: true, required: true, otherScopesToo: true, offered: offeredOf(THING, "thing") },
        { name: "firstCount", label: "How many of it", description: "How many of this side's thing each thing of the other side is related to.", type: "choice", options: COUNTS, required: true },
        { name: "second", label: "Other thing", description: "The thing at the other side; the same thing for a thing related to itself.", type: "items", of: THING, shows: "name", single: true, required: true, otherScopesToo: true, offered: offeredOf(THING, "thing") },
        { name: "secondCount", label: "How many of the other thing", description: "How many of the other side's thing each thing of this side is related to.", type: "choice", options: COUNTS, required: true },
      ],
      example: { name: "borrows", first: "<THG-01's fingerprint>", firstCount: "exactly one", second: "<THG-02's fingerprint>", secondCount: "any number" },
      check: (content, reader, itemId) => {
        const reading = new ModelReading(reader);
        const sides = [...new Set(sidesOf({ content }).filter((side): side is string => side != null))];
        const misplaced = speaksOfNoOwnThing(reading, sides, "A relationship");
        return misplaced.length > 0 ? misplaced : relationshipNameTaken(reading, content, itemId);
      },
      display: (parts) => {
        const [first, second] = [parts.names("first")[0] ?? NONE_CHOSEN, parts.names("second")[0] ?? NONE_CHOSEN];
        return `${parts.text("name")}: each ${second} is related to ${counted(parts.text("firstCount"), first)}, and each ${first} to ${counted(parts.text("secondCount"), second)}`;
      },
      names: { shownBy: (parts) => parts.text("name"), foundBy: (parts) => [parts.text("name")] },
    },
    {
      kind: KIND_OF_LINK,
      label: "Kind-of link",
      plural: "Kind-of links",
      code: "KND",
      question: "Which thing is a kind of another, holding every fact and relationship the other holds?",
      rules: [
        "A thing is a kind of one other thing at most, and never, through the things it is a kind of, a kind of itself.",
        "It makes a thing a kind of only a thing that the items of the first thing's scope may depend on, so a product-wide thing is never a kind of a module's thing.",
      ],
      fields: [
        { name: "kind", label: "Thing", description: `The thing of ${placeOf(level)} that is a kind of the other.`, type: "items", of: THING, shows: "name", single: true, required: true },
        { name: "of", label: "Kind of", description: "The thing it is a kind of.", type: "items", of: THING, shows: "name", single: true, required: true, otherScopesToo: true, offered: offeredOf(THING, "thing") },
      ],
      example: { kind: "<THG-03's fingerprint>", of: "<THG-02's fingerprint>" },
      check: (content, reader, itemId) => {
        const reading = new ModelReading(reader);
        const [kind, of] = [chosenOne(content, "kind"), chosenOne(content, "of")];
        if (kind == null || of == null) return [];
        if (kind === of) return [`${reading.nameOf(kind)} cannot be a kind of itself.`];
        const other = reading.entriesOf(KIND_OF_LINK).find((link) => link.id !== itemId && chosenOne(link.content, "kind") === kind);
        if (other != null) return [`${reading.nameOf(kind)} is already a kind of ${reading.nameOf(chosenOne(other.content, "of"))}; a thing is a kind of one other thing at most.`];
        const seen = new Set<string>();
        for (let parent: string | null = of; parent != null && !seen.has(parent); parent = reading.parentOf(parent)) {
          if (parent === kind) return [`This would make ${reading.nameOf(kind)}, through the things it is a kind of, a kind of itself.`];
          seen.add(parent);
        }
        return [];
      },
      display: kindOfLinkName,
      names: { shownBy: kindOfLinkName, foundBy: () => [] },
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
        "In a module's model, it mentions at least one thing or fact of that module.",
      ],
      fields: [text("text", "Rule", 'What must always hold, with each thing and fact it speaks of marked as mentioned: type "#" to mention one.')],
      check: (content, reader) => {
        const reading = new ModelReading(reader);
        const mentioned = reading.mentionedBy({ content });
        if (mentioned.length === 0) return ["A domain rule mentions at least one thing or fact: mark each it speaks of as mentioned."];
        return speaksOfNoOwnThing(reading, mentioned.map(({ id }) => id), "A domain rule");
      },
      display: (parts) => parts.text("text"),
      names: { shownBy: (parts) => new ModelReading(parts.module).readable(parts.text("text")), foundBy: () => [] },
    },
  ];
}
