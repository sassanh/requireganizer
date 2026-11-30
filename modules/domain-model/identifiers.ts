/** The model register: a module's own model in each module, and the product-wide model at the product level. */
export const MODEL = "domain-model";

export const THING = "thing";
export const FACT = "fact";
export const SET_OF_WORDS = "set-of-words";
export const RELATIONSHIP = "relationship";
export const KIND_OF_LINK = "kind-of-link";
export const DOMAIN_RULE = "domain-rule";

/** Every kind of entry of the model. */
export const ENTRY_KINDS = [THING, FACT, SET_OF_WORDS, RELATIONSHIP, KIND_OF_LINK, DOMAIN_RULE] as const;

/** The kinds of value a fact takes besides a set of words. */
export const KINDS_OF_VALUE = ["text", "whole number", "decimal number", "date", "time of day", "date and time", "duration", "yes or no"] as const;

/** The kind of value of a fact whose values are the words of a set of words. */
export const WORDS_VALUE = "set of words";

/** How many of a side's thing each thing of the other side of a relationship is related to. */
export const COUNTS = ["exactly one", "at most one", "at least one", "any number"] as const;

/** Where a model is held: a module's own model, or the product-wide model of the product level. */
export type Level = "module" | "product";

/** The mark every entry of a module's own model is shown with, and no product-wide entry. */
export const MODULE_MARK = "◆";
