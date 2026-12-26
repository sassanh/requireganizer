import type { AgentId, AgentsView } from "agents";
import { threadKey } from "cascades";
import type { Store } from "store";

import { type ChoicePlace, type Choices, choicesFor } from "./choices";
import type { DelegationView, ReviewPartView, ReviewRequest, ThreadReviewView } from "./host";

/** What a Review request asks for: everything the thread or the register is on, or what changed since it was last reviewed. */
export type ReviewOf = ReviewRequest["of"];

/** Registers of a module or of the product level, as a Review request in a thread whose changes hold a unit names what it covers. */
type ChosenRegisters = NonNullable<ReviewRequest["covers"]>;

/** How many units a Review request carries from a part of what it may cover, as `of` asks. */
export const carried = (part: ReviewPartView, of: ReviewOf) => (of === "what changed" ? part.changed : part.units);

/** Whether a Review request would carry a unit from a part, as `of` asks; a part that carries none is never chosen. */
export const carriesAny = (part: ReviewPartView | undefined, of: ReviewOf): part is ReviewPartView => part != null && carried(part, of) > 0;

/** What a Review request asks for, as what it covers decides it. */
export interface ChosenReview {
  of: ReviewOf;
  /** What it says it covers; null where nothing is chosen. */
  covers: ReviewRequest["covers"];
  /** How many units it asks to review. */
  count: number;
  /** The agents with a finding or a choice open in what it covers: as only they can withdraw them, one of them comes first for it. */
  givers: AgentId[];
  /** The agents it would ask to review their own work. */
  ownWork: readonly AgentId[];
}

/** What the review of the registers whose turn it is for one asks for at first: what changed, while something did in each since it was last reviewed, else everything. */
function ofAtFirst(review: ThreadReviewView, { scopeId, registers }: ChosenRegisters): ReviewOf {
  const changed = registers.every((register) => carriesAny(review.parts.find((part) => part.scopeId === scopeId && part.register === register), "what changed"));
  return review.answered && changed ? "what changed" : "everything";
}

/**
 * The Review request in a thread of the registers chosen, `of` what the spec
 * owner asks for, or what comes first for them when they said nothing; in a
 * thread whose changes hold no unit, where nothing is chosen, of all it may
 * cover.
 */
export function chosenReview(review: ThreadReviewView, chosen: ChosenRegisters, of: ReviewOf = ofAtFirst(review, chosen)): ChosenReview {
  const { scopeId, registers } = chosen;
  const parts = review.parts.filter((part) => !review.held || (part.scopeId === scopeId && registers.includes(part.register) && carriesAny(part, of)));
  return {
    of,
    covers: review.held ? { scopeId, registers: parts.map(({ register }) => register) } : null,
    count: parts.reduce((sum, part) => sum + carried(part, of), 0),
    givers: parts.flatMap(({ givers }) => givers),
    ownWork: parts.flatMap(({ ownWork }) => ownWork),
  };
}

/** The Review request that opens a thread of its own on a register: of everything there. */
function registerReview(view: DelegationView, store: Store, { scopeId, register }: ChoicePlace): ChosenReview {
  return { of: "everything", covers: null, count: store.registerUnits(register).length, givers: [], ownWork: view.registerOwnWork[`${scopeId}/${register}`] ?? [] };
}

/**
 * A Review request as it is sent from a place, a thread or a register that
 * opens one, while nothing more is changed in it: what it asks for, as
 * `chosenReview` gives it, and the agents it can go to, one with a finding or
 * a choice open in what it covers first.
 */
export function reviewToSend(agents: AgentsView, view: DelegationView, store: Store, place: ChoicePlace, chosen: ChosenRegisters, of?: ReviewOf): ChosenReview & { choices: Choices } {
  const review = place.threadId == null ? undefined : view.threadReviews[threadKey({ scopeId: place.scopeId, threadId: place.threadId })];
  const request = review == null ? registerReview(view, store, place) : chosenReview(review, chosen, of);
  return { ...request, choices: choicesFor(agents, view, store, place, "review", request.givers) };
}
