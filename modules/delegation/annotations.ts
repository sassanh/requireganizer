import { isRecord } from "lib/json";
import type { ThreadMessage } from "workflow";

/** The key Delegation's annotations of a thread message are kept under. */
const OWN = "delegation";

/**
 * What a Review request in a thread whose changes hold a unit covers: the
 * units they hold, when it was sent, in the registers chosen of the module or
 * the product level chosen.
 */
export interface ReviewCovers {
  scopeId: string;
  registers: readonly string[];
  units: readonly string[];
}

/**
 * What a message from the spec owner asks besides an answer: the update of
 * its thread's register; a review, of what `covers` names, or of every unit
 * of the thread's register for null, and of only the units `units` names of
 * it, or of all of it for null; or that the thread be unparked. `toSign` is
 * how many of `units` needed the spec owner's signature when the review was
 * asked for; null for a review of all of it, or where the message keeps no
 * such number.
 */
export type Ask = { kind: "update" } | { kind: "review"; covers: ReviewCovers | null; units: readonly string[] | null; toSign: number | null } | { kind: "unpark" };

/** What a thread asks of the agent it is assigned to now: an answer to the spec owner's message, or what a message of theirs asks. */
export type ThreadAsk = { kind: "message" } | Ask;

/** What a thread asks, by kind alone, as a notice to an agent names it. */
export type AskKind = ThreadAsk["kind"];

function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((each) => typeof each === "string");
}

function isReviewCovers(value: unknown): value is ReviewCovers {
  return isRecord(value) && typeof value.scopeId === "string" && isTexts(value.registers) && isTexts(value.units);
}

function own(message: Pick<ThreadMessage, "annotations">): Record<string, unknown> | null {
  const value = message.annotations?.[OWN];
  return isRecord(value) ? value : null;
}

/** The annotation of the spec owner's message that asks for something besides an answer. */
export function asksAnnotation(ask: Ask): Readonly<Record<string, unknown>> {
  return { [OWN]: ask.kind === "review" ? { asks: "review", covers: ask.covers, units: ask.units, toSign: ask.toSign } : { asks: ask.kind } };
}

/** What a message from the spec owner asks besides an answer, as its annotation says; null for one that asks nothing more. */
export function messageAsks(message: Pick<ThreadMessage, "annotations">): Ask | null {
  const annotation = own(message);
  switch (annotation?.asks) {
    case "update":
      return { kind: "update" };
    case "unpark":
      return { kind: "unpark" };
    case "review": {
      const { covers, units, toSign } = annotation;
      return { kind: "review", covers: isReviewCovers(covers) ? covers : null, units: isTexts(units) ? units : null, toSign: typeof toSign === "number" ? toSign : null };
    }
    default:
      return null;
  }
}
