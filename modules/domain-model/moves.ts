import { mentionsIn, ScopeLevel, textValue } from "workflow";

import { DOMAIN_RULE, KIND_OF_LINK, RELATIONSHIP, SET_OF_WORDS, THING } from "./identifiers";
import { chosenOne, ModelReading, sidesOf } from "./model";

/** Whether an entry's place can change: a thing's or a set of words', between a module and the whole product. */
export function movable(kind: string): boolean {
  return kind === THING || kind === SET_OF_WORDS;
}

/**
 * The entries that move when the spec owner moves a thing or a set of
 * words, each then held where the things it speaks of are defined: a set of
 * words alone; a thing with its facts; and a module's thing, moved to the
 * whole product, also with the module's relationships, kind-of links making
 * it a kind of something, and domain rules that then speak of none of the
 * module's own things.
 */
export function movingWith(model: ModelReading, id: string): string[] {
  const entry = model.entry(id);
  if (entry == null || entry.kind !== THING) return [id];
  const moving = new Set([id, ...model.factsOf(id).filter(({ scope }) => Object.is(scope, entry.scope)).map((fact) => fact.id)]);
  if (model.level !== ScopeLevel.Module || !model.isOwn(entry)) return [...moving];
  const own = (kind: string) => model.entriesOf(kind).filter((candidate) => model.isOwn(candidate));
  for (const relationship of own(RELATIONSHIP)) {
    if (!model.speaksOfOwn(sidesOf(relationship), moving)) moving.add(relationship.id);
  }
  for (const link of own(KIND_OF_LINK)) {
    if (chosenOne(link.content, "kind") === id) moving.add(link.id);
  }
  for (const rule of own(DOMAIN_RULE)) {
    if (!model.speaksOfOwn(mentionsIn(textValue(rule.content.text)).map(({ itemId }) => itemId), moving)) moving.add(rule.id);
  }
  return [...moving];
}
