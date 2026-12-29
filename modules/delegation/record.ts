import type { AgentId } from "agents/record";
import { type ThreadPlace, threadKey } from "cascades";
import { isRecord, isTime } from "lib/json";

/**
 * How a thread stopped waiting for an agent: answered by the agent that had
 * it, withdrawn by the spec owner, resolved by them, or set waiting anew by
 * a later message from them.
 */
export type WaitEnd = "answered" | "withdrawn" | "resolved" | "set waiting anew";

/** One wait of a thread for an agent: from a message from the spec owner in it until it ends. Its times are null where they are not known, as after an import without thread times. */
export interface Wait {
  id: string;
  scopeId: string;
  threadId: string;
  /** The spec owner's message that set the thread waiting. */
  messageId: string;
  since: string | null;
  ended: { how: WaitEnd; at: string | null } | null;
}

/** How an agent's assignment to a thread ended. */
export type AssignmentEnd = "replied" | "failed" | "stopped" | "archived";

/**
 * A thread handed to one agent, from when the spec owner assigned it until
 * the agent replies, fails, is stopped or is archived. It goes on through
 * every wait of the thread meanwhile. Its id is what the agent passes back.
 * Its `end` alone says that it ended: its times are null where they are not
 * known, as after an import without thread times. One that goes on has no
 * `until`, and one that ended lacks it only where `since` is not known either.
 */
export interface Assignment {
  id: string;
  scopeId: string;
  threadId: string;
  agentId: AgentId;
  since: string | null;
  until: string | null;
  end: AssignmentEnd | null;
}

/** Why an agent failed to answer a thread, shown until the thread is assigned again, and when, null where that is not known. */
export interface Failure {
  agentId: AgentId;
  why: string;
  at: string | null;
}

/** An item version an agent wrote, by the item and the version's revision. */
export interface Written {
  itemId: string;
  revision: string;
  agentId: AgentId;
}

/** A Review request the spec owner cancelled before it was answered, by its message, and when, null where that is not known. */
export interface CancelledReview {
  scopeId: string;
  threadId: string;
  messageId: string;
  at: string | null;
}

/**
 * Auto-assign in a thread where the spec owner turned it on: since when it is
 * on, and whether it sends choices too, rather than stop at one; or, once it
 * turned itself off, why, until the spec owner turns it on again or acts in
 * the thread itself: sends or assigns something there, resolves, parks or
 * unparks it, cancels its Review request, takes an agent off its workers or
 * decides a request to park made in it. What they do to the items it changed,
 * or to a finding or a choice open in it, is no such act.
 */
export type AutoAssignState = { onSince: string; sendsChoices: boolean } | { offBecause: string };

/**
 * What the Delegation module keeps beside a project, apart from its history:
 * no undo, redo or step gone to changes the waits kept here, except where it
 * takes back or redoes an import in place of the project; whether a thread
 * waits now is `waitingThreads`'s to say.
 */
export interface DelegationRecord {
  waits: Wait[];
  assignments: Assignment[];
  /** By thread key. */
  failures: Record<string, Failure>;
  /** The agent of each module that has one, by module id. */
  scopeAgents: Record<string, AgentId>;
  writers: Written[];
  /** The thread each internal agent was started in, for those started for a thread. */
  startedIn: Record<AgentId, ThreadPlace>;
  /**
   * Each thread's workers, by thread key: the agent that started it and
   * every agent assigned to it for work, apart from a Review request, until
   * the spec owner removes it or the thread is resolved.
   */
  workers: Record<string, AgentId[]>;
  /** The Review requests the spec owner cancelled: a thread no longer asks for a review from them. */
  cancelledReviews: CancelledReview[];
  /** Auto-assign, by thread key, in each thread where it is on or turned itself off; it is off in every other. */
  autoAssign: Record<string, AutoAssignState>;
  /** The messages auto-assign sent, by id. */
  sentByAutoAssign: string[];
}

/** What an export holds of Delegation's record: nothing of auto-assign, which is a local tool. */
export type ExportedDelegation = Omit<DelegationRecord, "autoAssign" | "sentByAutoAssign">;

export const EMPTY_RECORD: DelegationRecord = { waits: [], assignments: [], failures: {}, scopeAgents: {}, writers: [], startedIn: {}, workers: {}, cancelledReviews: [], autoAssign: {}, sentByAutoAssign: [] };

const text = (value: unknown): value is string => typeof value === "string";
const timeOrNull = (value: unknown): value is string | null => value === null || isTime(value);
const WAIT_ENDS: readonly WaitEnd[] = ["answered", "withdrawn", "resolved", "set waiting anew"];
const ASSIGNMENT_ENDS: readonly AssignmentEnd[] = ["replied", "failed", "stopped", "archived"];

function waitOf(value: unknown): Wait | null {
  if (!isRecord(value) || !text(value.id) || !text(value.scopeId) || !text(value.threadId) || !text(value.messageId) || !timeOrNull(value.since)) return null;
  const ended = value.ended;
  if (ended !== null && (!isRecord(ended) || !timeOrNull(ended.at) || !WAIT_ENDS.includes(ended.how as WaitEnd))) return null;
  return { id: value.id, scopeId: value.scopeId, threadId: value.threadId, messageId: value.messageId, since: value.since, ended: ended == null ? null : { how: ended.how as WaitEnd, at: ended.at as string | null } };
}

function assignmentOf(value: unknown): Assignment | null {
  if (!isRecord(value) || !text(value.id) || !text(value.scopeId) || !text(value.threadId) || !text(value.agentId) || !timeOrNull(value.since) || !timeOrNull(value.until)) return null;
  if (value.end !== null && !ASSIGNMENT_ENDS.includes(value.end as AssignmentEnd)) return null;
  if (value.end === null ? value.until !== null : value.until === null && value.since !== null) return null;
  return { id: value.id, scopeId: value.scopeId, threadId: value.threadId, agentId: value.agentId, since: value.since, until: value.until, end: value.end as AssignmentEnd | null };
}

function entries<Value>(value: unknown, read: (entry: unknown) => Value | null): Record<string, Value> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const parsed = read(entry);
    return parsed == null ? [] : [[key, parsed]];
  }));
}

/** What a project's record keeps of Delegation; what cannot be read is left out. */
export function parseDelegationRecord(value: unknown): DelegationRecord {
  if (!isRecord(value)) return EMPTY_RECORD;
  const list = <Value>(entry: unknown, read: (item: unknown) => Value | null): Value[] => (Array.isArray(entry) ? entry.flatMap((item) => read(item) ?? []) : []);
  return {
    waits: list(value.waits, waitOf),
    assignments: list(value.assignments, assignmentOf),
    failures: entries(value.failures, (entry) => (isRecord(entry) && text(entry.agentId) && text(entry.why) && timeOrNull(entry.at) ? { agentId: entry.agentId, why: entry.why, at: entry.at } : null)),
    scopeAgents: entries(value.scopeAgents, (entry) => (text(entry) ? entry : null)),
    writers: list(value.writers, (entry) => (isRecord(entry) && text(entry.itemId) && text(entry.revision) && text(entry.agentId) ? { itemId: entry.itemId, revision: entry.revision, agentId: entry.agentId } : null)),
    startedIn: entries(value.startedIn, (entry) => (isRecord(entry) && text(entry.scopeId) && text(entry.threadId) ? { scopeId: entry.scopeId, threadId: entry.threadId } : null)),
    workers: entries(value.workers, (entry) => (Array.isArray(entry) && entry.every(text) && entry.length > 0 ? [...new Set(entry)] : null)),
    cancelledReviews: list(value.cancelledReviews, (entry) =>
      isRecord(entry) && text(entry.scopeId) && text(entry.threadId) && text(entry.messageId) && timeOrNull(entry.at) ? { scopeId: entry.scopeId, threadId: entry.threadId, messageId: entry.messageId, at: entry.at } : null,
    ),
    autoAssign: entries(value.autoAssign, (entry) => {
      if (!isRecord(entry)) return null;
      if (isTime(entry.onSince) && typeof entry.sendsChoices === "boolean") return { onSince: entry.onSince, sendsChoices: entry.sendsChoices };
      return text(entry.offBecause) ? { offBecause: entry.offBecause } : null;
    }),
    sentByAutoAssign: list(value.sentByAutoAssign, (entry) => (text(entry) ? entry : null)),
  };
}

/** A record with none of its times. */
function withoutTimes(record: ExportedDelegation): ExportedDelegation {
  return {
    ...record,
    waits: record.waits.map((wait) => ({ ...wait, since: null, ended: wait.ended == null ? null : { ...wait.ended, at: null } })),
    assignments: record.assignments.map((assignment) => ({ ...assignment, since: null, until: null })),
    failures: Object.fromEntries(Object.entries(record.failures).map(([key, failure]) => [key, { ...failure, at: null }])),
    cancelledReviews: record.cancelledReviews.map((cancelled) => ({ ...cancelled, at: null })),
  };
}

/**
 * What an export holds of Delegation's record: what it keeps of the threads
 * the export holds, their waits, assignments and failures and the agents
 * started in them, their workers and the Review requests cancelled in them,
 * with each module's agent and which agent wrote which version; null when
 * that is nothing. Without the times of its threads, it holds no time: each
 * tells when a message was sent or a thread resolved.
 */
export function exportedDelegation(value: unknown, threads: readonly ThreadPlace[], withThreadTimes = true): ExportedDelegation | null {
  const kept = parseDelegationRecord(value);
  const record = withThreadTimes ? kept : withoutTimes(kept);
  const held = new Set(threads.map(threadKey));
  const exported: ExportedDelegation = {
    waits: record.waits.filter((wait) => held.has(threadKey(wait))),
    assignments: record.assignments.filter((assignment) => held.has(threadKey(assignment))),
    failures: Object.fromEntries(Object.entries(record.failures).filter(([key]) => held.has(key))),
    scopeAgents: record.scopeAgents,
    writers: record.writers,
    startedIn: Object.fromEntries(Object.entries(record.startedIn).filter(([, place]) => held.has(threadKey(place)))),
    workers: Object.fromEntries(Object.entries(record.workers).filter(([key]) => held.has(key))),
    cancelledReviews: record.cancelledReviews.filter((cancelled) => held.has(threadKey(cancelled))),
  };
  const empty =
    exported.waits.length === 0 &&
    exported.assignments.length === 0 &&
    Object.keys(exported.failures).length === 0 &&
    Object.keys(exported.scopeAgents).length === 0 &&
    exported.writers.length === 0 &&
    Object.keys(exported.startedIn).length === 0 &&
    Object.keys(exported.workers).length === 0 &&
    exported.cancelledReviews.length === 0;
  return empty ? null : exported;
}
