import { type CascadeNote, type DoneMark, FRONT_ASKS, FrontAsk, type FrontWork, type RegisterAt, type ReviewAnswer } from "cascades";
import { UserFacingError } from "lib/errors";
import type { ThreadMessage } from "workflow";

import { messageAsks } from "./annotations";
import { comparable } from "./desk";

/** How many times auto-assign sends a register to review with nothing from the spec owner in between. */
export const MOST_AUTO_REVIEWS = 3;

/** The line under each choice in an "Address" auto-assign sends, in place of the one the spec owner writes their choice in: the agent follows what it knows they chose, and leaves the rest to them. */
export const CHOICE_IF_KNOWN = "My choice: follow it only if you already know it from our conversation, this thread or the spec. If not, leave it to me: say so in your reply, and don't mark this register done, only the others.";

/** A thread as auto-assign goes on in it from an agent's reply. */
export interface RepliedThread {
  /** Its messages, the reply the last of them. */
  messages: readonly ThreadMessage[];
  /** The rows of its cascade's front. */
  front: readonly FrontWork[];
  /** Its done marks that count. */
  doneMarks: readonly DoneMark[];
  reviewAnswers: readonly ReviewAnswer[];
  /** The findings, choices and pointers open in it. */
  notes: readonly CascadeNote[];
  /** Since when auto-assign is on in it. */
  onSince: string;
  /** The messages auto-assign sent, by id. */
  sentByAutoAssign: readonly string[];
}

/** What auto-assign asks an agent for next in a thread: what the rows named ask for. */
export interface NextAsk {
  ask: FrontAsk;
  rows: FrontWork[];
}

/** How many of these messages are Review requests that cover a register. */
function reviewRequestsOf(messages: readonly ThreadMessage[], { scopeId, register }: RegisterAt): number {
  return messages.filter((message) => {
    const ask = messageAsks(message);
    return ask?.kind === "review" && ask.covers?.scopeId === scopeId && ask.covers.registers.includes(register);
  }).length;
}

/**
 * What an agent's reply hands on to an agent, all of it auto-assign's own
 * rule: for a Review answer, the rows of the front that ask to be updated for
 * a finding or a choice that it gave or left open, all at once; else the rows
 * that ask for a review and were marked done since auto-assign is on, by this
 * reply or another, in the first module that has any or in the product level,
 * as a Review request covers one. Null for nothing, such as after a reply that
 * is no Review answer and marks nothing done. Refused, `labelOf` naming the
 * register, once auto-assign sent one of them to review as often as it may
 * since the spec owner's last own message there.
 */
export function nextAsk({ messages, front, doneMarks, reviewAnswers, notes, onSince, sentByAutoAssign }: RepliedThread, labelOf: (at: RegisterAt) => string): NextAsk | null {
  const reply = messages.at(-1)!;
  const answer = reviewAnswers.find(({ messageId }) => messageId === reply.id);
  if (answer == null && !doneMarks.some(({ messageId }) => messageId === reply.id)) return null;
  const whileOn = ({ at }: { at: string | null }) => comparable(at) >= onSince;
  const found = new Set(answer == null ? [] : [...answer.left, ...notes.flatMap(({ id, messageId }) => (messageId === reply.id ? [id] : []))]);
  const updates = front.filter((row) => FRONT_ASKS[row.state] === FrontAsk.Update && row.notes.some(({ id, answered }) => !answered && found.has(id)));
  const done = doneMarks.filter(whileOn);
  const reviews = front.filter((row) => FRONT_ASKS[row.state] === FrontAsk.Review && done.some(({ scopeId, register }) => scopeId === row.scopeId && register === row.register));
  const next: NextAsk = updates.length > 0 ? { ask: FrontAsk.Update, rows: updates } : { ask: FrontAsk.Review, rows: reviews.filter(({ scopeId }) => scopeId === reviews[0]!.scopeId) };
  const lastOwn = messages.findLastIndex((message) => message.author.kind === "person" && !sentByAutoAssign.includes(message.id));
  const sent = messages.slice(lastOwn + 1).filter(whileOn);
  const often = next.rows.find((row) => reviewRequestsOf(sent, row) >= MOST_AUTO_REVIEWS);
  if (often != null) throw new UserFacingError(`“${labelOf(often)}” was reviewed ${MOST_AUTO_REVIEWS} times without you. Read its last review, then turn auto-assign on again and send “Address” or “Review” yourself.`);
  return next.rows.length === 0 ? null : next;
}
