import type { AgentId } from "agents/record";
import { type CascadesHost, type ThreadPlace, threadKey } from "cascades";
import { UserFacingError } from "lib/errors";
import { PRODUCT_LEVEL_ID, type ProjectStore, scopeDisplayName } from "modules";
import type { Store } from "store";
import { uuid } from "utilities";
import { revisionOf, type Scope, type Thread } from "workflow";

import { type Assignment, type AssignmentEnd, type DelegationRecord, EMPTY_RECORD, parseDelegationRecord, type Wait, type WaitEnd } from "./record";
import { type HeldThread, isHeld, type OpenScope, openScopes, type ReviewAnswersOf, threadSummary, type WaitingThread, waitingThreads } from "./waiting";

/** A thread waiting for an agent as the spec owner sees it. */
export interface WaitingThreadState extends WaitingThread {
  /** What it asks, in one line. */
  summary: string;
}

/** Something besides threads agents have that the spec owner confirms before an action, such as an agent reviewing its own work. */
export interface ConfirmationNote {
  key: string;
  text: string;
}

/**
 * An action of the spec owner's refused until they confirm what it
 * concerns: stopping the agents on the threads it names, and each note.
 */
export class ConfirmationNeededError extends UserFacingError {
  constructor(
    readonly threads: readonly WaitingThreadState[],
    readonly notes: readonly ConfirmationNote[],
  ) {
    super(
      [
        ...(threads.length === 0 ? [] : [`This concerns ${threads.length === 1 ? "a thread an agent has" : "threads agents have"}: ${threads.map(({ summary }) => summary).join("; ")}.`]),
        ...notes.map(({ text }) => text),
      ].join(" "),
    );
    this.name = "ConfirmationNeededError";
  }
}

/**
 * An action by the spec owner that may concern threads agents have,
 * checked before it is carried out.
 */
export type SpecOwnerAction =
  | { kind: "resolve thread"; scopeId: string; threadId: string }
  /**
   * A message in a thread, or one opening a thread, on a unit or on the
   * register itself; it sets the thread waiting anew, assigned to `to`, or to
   * none.
   */
  | { kind: "send message"; scopeId: string; threadId: string | null; to: AgentId | null }
  /** Parking or unparking the cascades of threads, which takes them from the agents that have them. */
  | { kind: "park or unpark"; threads: readonly ThreadPlace[] }
  | { kind: "assign"; key: string; agentId: AgentId }
  /** Undo, redo, going to a step or another state shown in place of the project: its modules as the move would leave them. */
  | { kind: "move in history"; after: readonly OpenScope[] }
  /** Archiving an agent, with what the Agents module asks the spec owner to confirm of it. */
  | { kind: "archive"; agentId: AgentId; asks: readonly ConfirmationNote[] };

/** The key of the note on the open work resolving a thread closes. */
const OPEN_WORK = "open work";

/** The key of the note on an agent reviewing its own work. */
const OWN_WORK = "review of own work";

const now = () => new Date().toISOString();

/**
 * The open project's threads waiting for an agent and the agents that have
 * them, kept beside the project through `keep`, so that no undo, redo or
 * step gone to changes either; with the agent of each module, the item
 * versions agents wrote and the thread each internal agent was started in.
 * Every rule on what waits, who has it and what an action concerns lives
 * here.
 */
export class Desk {
  private record: DelegationRecord = EMPTY_RECORD;
  /** When each assignment's agent was last notified of its thread, and when it last read it, by assignment. */
  private readonly notified = new Map<string, string>();
  private readonly read = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly agentMessageListeners = new Set<(place: ThreadPlace, by: AgentId) => void>();

  constructor(
    /** The open project; null while no project is open. */
    private readonly project: () => ProjectStore | null,
    /** Keep the record beside the open project. */
    private readonly keep: (record: DelegationRecord) => void,
    /** Each thread's cascade. */
    readonly cascades: CascadesHost,
  ) {}

  /** The replies of a thread that are Review answers, by message id. */
  readonly reviewAnswersOf: ReviewAnswersOf = (place) => new Set(this.cascades.desk.reviewAnswerIds(place));

  /** The open project's modules and its product level; none while no project is open. */
  scopes(): OpenScope[] {
    const project = this.project();
    return project == null ? [] : openScopes(project);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed(): void {
    for (const listener of this.listeners) listener();
  }

  private save(record: DelegationRecord): void {
    this.record = record;
    this.keep(record);
    this.changed();
  }

  /** A project opened, with what its record keeps. */
  load(value: unknown): void {
    this.record = parseDelegationRecord(value);
    this.notified.clear();
    this.read.clear();
    this.changed();
  }

  get kept(): DelegationRecord {
    return this.record;
  }

  /** The product level; null while the project has no modules. */
  productLevel(): OpenScope | null {
    return this.scopes().find(({ id }) => id === PRODUCT_LEVEL_ID) ?? null;
  }

  scope(scopeId: string): OpenScope {
    const found = this.scopes().find(({ id }) => id === scopeId);
    if (found == null) throw new UserFacingError("That module or the product level is no longer open.");
    return found;
  }

  waiting(scopes: readonly OpenScope[] = this.scopes()): WaitingThread[] {
    return waitingThreads(scopes, this.record, this.reviewAnswersOf);
  }

  held(): HeldThread[] {
    return this.waiting().filter(isHeld);
  }

  waitingThread(key: string): WaitingThread {
    const waiting = this.waiting().find((candidate) => candidate.key === key);
    if (waiting == null) throw new UserFacingError("That thread no longer waits for an agent.");
    return waiting;
  }

  /** The wait of a thread, if it waits for an agent. */
  waitingIn(scopeId: string, threadId: string): WaitingThread | null {
    return this.waiting().find((waiting) => waiting.scopeId === scopeId && waiting.thread.id === threadId) ?? null;
  }

  /** The waiting thread an assignment is for, while the assignment goes on; refused when it ended or is another agent's. */
  requireAssigned(agentId: AgentId, assignmentId: string): HeldThread {
    const held = this.held().find((waiting) => waiting.holder.assignmentId === assignmentId);
    if (held == null || held.holder.agentId !== agentId) throw new UserFacingError("That thread is not assigned to you now, so only the agent it is assigned to can report on it.");
    return held;
  }

  summary(waiting: WaitingThread): string {
    const project = this.project();
    return threadSummary(waiting, this.scope(waiting.scopeId).store, project == null ? null : scopeDisplayName(project, waiting.scopeId));
  }

  state(waiting: WaitingThread): WaitingThreadState {
    return { ...waiting, summary: this.summary(waiting) };
  }

  // What the record says of agents and threads.

  /** The agent the spec owner last assigned a thread to; null for a thread never assigned. */
  lastAssigned(place: ThreadPlace): AgentId | null {
    return this.record.assignments.findLast((assignment) => assignment.scopeId === place.scopeId && assignment.threadId === place.threadId)?.agentId ?? null;
  }

  /** The agent that wrote an item version, if an agent did. */
  writerOf(itemId: string, revision: string): AgentId | null {
    return this.record.writers.findLast((written) => written.itemId === itemId && written.revision === revision)?.agentId ?? null;
  }

  /**
   * Whether an agent took part in a unit: wrote an item's current version,
   * removing it included, wrote the current version of an item a coverage
   * counts toward, or made the change an impact is on, which is its item's
   * current version.
   */
  tookPartIn(agentId: AgentId, scope: Scope, unitId: string): boolean {
    const state = scope.unitState(unitId);
    if (state == null) return false;
    const wrote = (itemId: string) => {
      const version = scope.findLinked(itemId)?.version;
      return version != null && this.writerOf(itemId, revisionOf(version)) === agentId;
    };
    if (state.kind === "coverage") return state.referencing.some(wrote);
    return wrote(state.itemId);
  }

  /** Whether an agent took part in any item, coverage or impact of a register. */
  tookPartInAnyOf(agentId: AgentId, store: Store, register: string): boolean {
    return store.registerUnits(register).some(({ unitId }) => this.tookPartIn(agentId, store, unitId));
  }

  // Changes of state.

  /** The spec owner's message in a thread set it waiting; whatever waited in the thread before ends. Returns the wait. */
  setWaiting(scopeId: string, threadId: string, messageId: string): Wait {
    const at = now();
    const wait: Wait = { id: uuid(), scopeId, threadId, messageId, since: at, ended: null };
    this.save({
      ...this.record,
      waits: [...this.record.waits.map((kept) => (kept.ended == null && kept.scopeId === scopeId && kept.threadId === threadId ? { ...kept, ended: { how: "set waiting anew" as const, at } } : kept)), wait],
    });
    return wait;
  }

  private endWait(scopeId: string, threadId: string, how: WaitEnd): void {
    const at = now();
    this.save({ ...this.record, waits: this.record.waits.map((wait) => (wait.ended == null && wait.scopeId === scopeId && wait.threadId === threadId ? { ...wait, ended: { how, at } } : wait)) });
  }

  /** Hand a waiting thread no agent has to an agent; what it failed with before is no longer shown. */
  assign(key: string, agentId: AgentId): Assignment {
    const waiting = this.waitingThread(key);
    if (waiting.holder != null) throw new UserFacingError("An agent has that thread. Stop it first.");
    const assignment: Assignment = { id: uuid(), scopeId: waiting.scopeId, threadId: waiting.thread.id, agentId, since: now(), until: null, end: null };
    const { [threadKey({ scopeId: waiting.scopeId, threadId: waiting.thread.id })]: _shown, ...failures } = this.record.failures;
    this.save({ ...this.record, assignments: [...this.record.assignments, assignment], failures });
    return assignment;
  }

  /** End an assignment that goes on. */
  endAssignment(assignmentId: string, end: AssignmentEnd, failure: string | null = null): void {
    const assignment = this.record.assignments.find(({ id }) => id === assignmentId);
    if (assignment == null || assignment.until != null) return;
    const at = now();
    const failures = failure == null ? this.record.failures : { ...this.record.failures, [threadKey(assignment)]: { agentId: assignment.agentId, why: failure, at } };
    this.save({ ...this.record, assignments: this.record.assignments.map((kept) => (kept.id === assignmentId ? { ...kept, until: at, end } : kept)), failures });
  }

  /** The agent that has a thread replied in it: the assignment ends, and the thread no longer waits. */
  answered(scopeId: string, threadId: string): void {
    const held = this.waitingIn(scopeId, threadId);
    if (held?.holder == null) return;
    this.endAssignment(held.holder.assignmentId, "replied");
    this.endWait(scopeId, threadId, "answered");
  }

  /** The spec owner resolved a thread: it no longer waits. */
  resolved(scopeId: string, threadId: string): void {
    this.endWait(scopeId, threadId, "resolved");
  }

  /** Withdraw a thread no agent has from waiting; it shows that it was withdrawn and when. */
  withdraw(key: string): void {
    const waiting = this.waitingThread(key);
    if (waiting.holder != null) throw new UserFacingError("An agent has that thread. Stop it before withdrawing the thread.");
    this.endWait(waiting.scopeId, waiting.thread.id, "withdrawn");
  }

  setScopeAgent(scopeId: string, agentId: AgentId | null): void {
    const { [scopeId]: _cleared, ...scopeAgents } = this.record.scopeAgents;
    this.save({ ...this.record, scopeAgents: agentId == null ? scopeAgents : { ...scopeAgents, [scopeId]: agentId } });
  }

  /** An agent was archived: no module has it as its agent any more. */
  clearScopeAgent(agentId: AgentId): void {
    if (!Object.values(this.record.scopeAgents).includes(agentId)) return;
    this.save({ ...this.record, scopeAgents: Object.fromEntries(Object.entries(this.record.scopeAgents).filter(([, kept]) => kept !== agentId)) });
  }

  startedIn(agentId: AgentId, place: ThreadPlace): void {
    this.save({ ...this.record, startedIn: { ...this.record.startedIn, [agentId]: place } });
  }

  /** A thread of the open project, if its module or the product level holds it. */
  threadAt(place: ThreadPlace): Thread | null {
    return this.scopes().find(({ id }) => id === place.scopeId)?.store.threads.find(({ id }) => id === place.threadId) ?? null;
  }

  /** Another agent than the one that has it, if any, added a message to a thread: hear of it to tell the agent that has it. */
  onAgentMessage(listener: (place: ThreadPlace, by: AgentId) => void): () => void {
    this.agentMessageListeners.add(listener);
    return () => this.agentMessageListeners.delete(listener);
  }

  /** An agent added a message to a thread without answering it. */
  agentMessaged(place: ThreadPlace, by: AgentId): void {
    for (const listener of this.agentMessageListeners) listener(place, by);
  }

  /** An agent wrote these item versions. */
  noteWritten(agentId: AgentId, versions: readonly { itemId: string; revision: string }[]): void {
    if (versions.length === 0) return;
    this.save({ ...this.record, writers: [...this.record.writers, ...versions.map((version) => ({ ...version, agentId }))] });
  }

  noteNotified(assignmentId: string): void {
    this.notified.set(assignmentId, now());
  }

  /** An agent read a thread, such as with get_thread: an assignment of it to that thread counts it read now. */
  noteRead(agentId: AgentId, scopeId: string, threadId: string): void {
    const held = this.waitingIn(scopeId, threadId);
    if (held?.holder?.agentId === agentId) this.read.set(held.holder.assignmentId, now());
  }

  /** Whether the agent of an assignment read its thread since it was last notified of it. */
  readSinceNotified(assignmentId: string): boolean {
    const notified = this.notified.get(assignmentId);
    const read = this.read.get(assignmentId);
    return notified != null && read != null && read >= notified;
  }

  // What the threads agents have ask to confirm.

  /** The note on an agent reviewing a register it took part in a unit of, or a thread's unit or what its cascade changed; none otherwise. */
  ownWorkNote(scopeId: string, threadId: string | null, register: string, agentId: AgentId | null, labelOf: (agentId: AgentId) => string): ConfirmationNote | null {
    if (agentId == null || !this.didOwnWork(agentId, scopeId, threadId, register)) return null;
    return { key: OWN_WORK, text: `“${labelOf(agentId)}” did work in this thread or took part in what it is on, so it would review its own work.` };
  }

  /**
   * Whether an agent did work in a thread or took part in what it is on: it
   * made a change for the thread, or took part in its unit, or, for a thread
   * on a register or one not yet opened, a unit of the register.
   */
  didOwnWork(agentId: AgentId, scopeId: string, threadId: string | null, register: string): boolean {
    const { store } = this.scope(scopeId);
    const thread = threadId == null ? null : this.threadAt({ scopeId, threadId });
    if (thread != null && this.cascades.desk.cascade({ scopeId, threadId: thread.id }).writes.some(({ by }) => by.kind === "agent" && by.agentId === agentId)) return true;
    if (thread?.unitId != null) return store.unitState(thread.unitId) != null && this.tookPartIn(agentId, store, thread.unitId);
    return this.tookPartInAnyOf(agentId, store, register);
  }

  /**
   * What an action of the spec owner concerns: the threads agents have whose
   * wait it would end or set waiting for another, whose cascade it parks or
   * unparks, or whose agent it archives; an agent it assigns a review of its
   * own work; and what is still open in a thread it resolves.
   */
  concernedBy(action: SpecOwnerAction, labelOf: (agentId: AgentId) => string): { threads: HeldThread[]; notes: ConfirmationNote[] } {
    const held = this.held();
    switch (action.kind) {
      case "resolve thread": {
        const open = this.cascades.openNotesText({ scopeId: action.scopeId, threadId: action.threadId });
        return {
          threads: held.filter((waiting) => waiting.scopeId === action.scopeId && waiting.thread.id === action.threadId),
          notes: open == null ? [] : [{ key: OPEN_WORK, text: open }],
        };
      }
      case "send message":
        return { threads: held.filter((waiting) => waiting.scopeId === action.scopeId && action.threadId != null && waiting.thread.id === action.threadId && waiting.holder.agentId !== action.to), notes: [] };
      case "park or unpark":
        return { threads: held.filter((waiting) => action.threads.some(({ scopeId, threadId }) => waiting.scopeId === scopeId && waiting.thread.id === threadId)), notes: [] };
      case "assign": {
        const assigned = this.waitingThread(action.key);
        const note = assigned.ask.kind === "review" ? this.ownWorkNote(assigned.scopeId, assigned.thread.id, assigned.register, action.agentId, labelOf) : null;
        return { threads: [], notes: note == null ? [] : [note] };
      }
      case "move in history":
        return {
          // A thread whose step that set it waiting would be taken back.
          threads: held.filter((waiting) => {
            const after = action.after.find(({ id }) => id === waiting.scopeId)?.store;
            const thread = after?.threads.find(({ id }) => id === waiting.thread.id);
            return after == null || thread == null || !thread.messages.some(({ id }) => id === waiting.thread.messageId);
          }),
          notes: [],
        };
      case "archive":
        return { threads: held.filter((waiting) => waiting.holder.agentId === action.agentId), notes: [...action.asks] };
    }
  }

  /**
   * Let an action of the spec owner's be carried out: refused while it
   * concerns what `confirmed` does not name. Returns the threads whose
   * agents are to be stopped for it.
   */
  check(action: SpecOwnerAction, confirmed: readonly string[], labelOf: (agentId: AgentId) => string): HeldThread[] {
    const { threads, notes } = this.concernedBy(action, labelOf);
    if (threads.some(({ key }) => !confirmed.includes(key)) || notes.some(({ key }) => !confirmed.includes(key))) {
      throw new ConfirmationNeededError(threads.map((waiting) => this.state(waiting)), notes);
    }
    return threads;
  }

  /** Every assignment, ended or not, for what threads show of who had them. */
  assignments(): readonly Assignment[] {
    return this.record.assignments;
  }
}
