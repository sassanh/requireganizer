import type { AgentId } from "agents/record";
import { type ThreadPlace, threadKey } from "cascades";
import { isRecord } from "lib/json";

/**
 * How a thread stopped waiting for an agent: answered by the agent that had
 * it, withdrawn by the spec owner, resolved by them, or set waiting anew by
 * a later message from them.
 */
export type WaitEnd = "answered" | "withdrawn" | "resolved" | "set waiting anew";

/** One wait of a thread for an agent: from a message from the spec owner in it until it ends. */
export interface Wait {
  id: string;
  scopeId: string;
  threadId: string;
  /** The spec owner's message that set the thread waiting. */
  messageId: string;
  since: string;
  ended: { how: WaitEnd; at: string } | null;
}

/** How an agent's assignment to a thread ended. */
export type AssignmentEnd = "replied" | "failed" | "stopped" | "archived";

/**
 * A thread handed to one agent, from when the spec owner assigned it until
 * the agent replies, fails, is stopped or is archived. It goes on through
 * every wait of the thread meanwhile. Its id is what the agent passes back.
 */
export interface Assignment {
  id: string;
  scopeId: string;
  threadId: string;
  agentId: AgentId;
  since: string;
  until: string | null;
  end: AssignmentEnd | null;
}

/** Why an agent failed to answer a thread, shown until the thread is assigned again. */
export interface Failure {
  agentId: AgentId;
  why: string;
  at: string;
}

/** An item version an agent wrote, by the item and the version's revision. */
export interface Written {
  itemId: string;
  revision: string;
  agentId: AgentId;
}

/** A Review request the spec owner cancelled before it was answered, by its message, and when. */
export interface CancelledReview {
  scopeId: string;
  threadId: string;
  messageId: string;
  at: string;
}

/**
 * What the Delegation module keeps beside a project, apart from its history:
 * no undo, redo or step gone to changes whether a thread waits or which
 * agent has it.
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
}

export const EMPTY_RECORD: DelegationRecord = { waits: [], assignments: [], failures: {}, scopeAgents: {}, writers: [], startedIn: {}, workers: {}, cancelledReviews: [] };

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const WAIT_ENDS: readonly WaitEnd[] = ["answered", "withdrawn", "resolved", "set waiting anew"];
const ASSIGNMENT_ENDS: readonly AssignmentEnd[] = ["replied", "failed", "stopped", "archived"];

function waitOf(value: unknown): Wait | null {
  if (!isRecord(value) || !text(value.id) || !text(value.scopeId) || !text(value.threadId) || !text(value.messageId) || !text(value.since)) return null;
  const ended = value.ended;
  if (ended !== null && (!isRecord(ended) || !text(ended.at) || !WAIT_ENDS.includes(ended.how as WaitEnd))) return null;
  return { id: value.id, scopeId: value.scopeId, threadId: value.threadId, messageId: value.messageId, since: value.since, ended: ended == null ? null : { how: ended.how as WaitEnd, at: ended.at as string } };
}

function assignmentOf(value: unknown): Assignment | null {
  if (!isRecord(value) || !text(value.id) || !text(value.scopeId) || !text(value.threadId) || !text(value.agentId) || !text(value.since) || !textOrNull(value.until)) return null;
  if (value.end !== null && !ASSIGNMENT_ENDS.includes(value.end as AssignmentEnd)) return null;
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
    failures: entries(value.failures, (entry) => (isRecord(entry) && text(entry.agentId) && text(entry.why) && text(entry.at) ? { agentId: entry.agentId, why: entry.why, at: entry.at } : null)),
    scopeAgents: entries(value.scopeAgents, (entry) => (text(entry) ? entry : null)),
    writers: list(value.writers, (entry) => (isRecord(entry) && text(entry.itemId) && text(entry.revision) && text(entry.agentId) ? { itemId: entry.itemId, revision: entry.revision, agentId: entry.agentId } : null)),
    startedIn: entries(value.startedIn, (entry) => (isRecord(entry) && text(entry.scopeId) && text(entry.threadId) ? { scopeId: entry.scopeId, threadId: entry.threadId } : null)),
    workers: entries(value.workers, (entry) => (Array.isArray(entry) && entry.every(text) && entry.length > 0 ? [...new Set(entry)] : null)),
    cancelledReviews: list(value.cancelledReviews, (entry) =>
      isRecord(entry) && text(entry.scopeId) && text(entry.threadId) && text(entry.messageId) && text(entry.at) ? { scopeId: entry.scopeId, threadId: entry.threadId, messageId: entry.messageId, at: entry.at } : null,
    ),
  };
}

/**
 * What an export holds of Delegation's record: what it keeps of the threads
 * the export holds, their waits, assignments and failures and the agents
 * started in them, their workers and the Review requests cancelled in
 * them, with each module's agent and which
 * agent wrote which version; null when that is nothing.
 */
export function exportedDelegation(value: unknown, threads: readonly ThreadPlace[]): DelegationRecord | null {
  const record = parseDelegationRecord(value);
  const held = new Set(threads.map(threadKey));
  const exported: DelegationRecord = {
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
