import { isRecord } from "lib/json";
import type { ThreadMessage } from "workflow";

/** The key Delegation's annotations of a thread message are kept under. */
const OWN = "delegation";

/**
 * What a message from the spec owner asks besides an answer: the update of
 * its thread's register, a review, of the units it names, or of everything
 * the thread is on for null, or that the thread be unparked.
 */
export type Ask = { kind: "update" } | { kind: "review"; units: readonly string[] | null } | { kind: "unpark" };

/** What a thread asks of the agent it is assigned to now: an answer to the spec owner's message, or what a message of theirs asks. */
export type ThreadAsk = { kind: "message" } | Ask;

/** What a thread asks, by kind alone, as a notice to an agent names it. */
export type AskKind = ThreadAsk["kind"];

function own(message: Pick<ThreadMessage, "annotations">): Record<string, unknown> | null {
  const value = message.annotations?.[OWN];
  return isRecord(value) ? value : null;
}

/** The annotation of the spec owner's message that asks for something besides an answer. */
export function asksAnnotation(ask: Ask): Readonly<Record<string, unknown>> {
  return { [OWN]: ask.kind === "review" ? { asks: "review", units: ask.units } : { asks: ask.kind } };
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
      const { units } = annotation;
      return { kind: "review", units: Array.isArray(units) && units.every((unit) => typeof unit === "string") ? units : null };
    }
    default:
      return null;
  }
}
