import type { AgentId } from "agents/record";
import { type CascadesHost, notedUnitId, parseThreadKey, type RegisterAt, type ThreadPlace, threadKey } from "cascades";
import type { AskedMove } from "history";
import { unitText, type UnitTextPart, UserFacingError } from "lib/errors";
import { PRODUCT_LEVEL_ID, type ProjectStore, scopeDisplayName } from "modules";
import { newId } from "utilities";
import { parseUnitId, revisionOf, type Scope, type Thread } from "workflow";

import { type Ask, messageAsks, type ThreadAsk } from "./annotations";
import { type Assignment, type AssignmentEnd, type AutoAssignState, type DelegationRecord, EMPTY_RECORD, parseDelegationRecord, type Wait, type WaitEnd, type Written } from "./record";
import { archivedScopes, cancelledReviewsIn, type HeldThread, isHeld, type OpenScope, openScopes, type ReviewAnswersOf, threadAsks, threadSummary, type WaitingThread, waitingThreads } from "./waiting";

/** A thread waiting for an agent as the spec owner sees it. */
export interface WaitingThreadState extends WaitingThread {
  /** What it asks, in one line. */
  summary: string;
}

/** A thread an agent has that an action of the spec owner's concerns, with whether the action would freeze it. */
export interface ConcernedThread extends WaitingThreadState {
  freezes: boolean;
}

/** A part of what a Review request in a thread may cover: units of one register of a module or the product level, those of them that changed since the thread's Review answers, and the agents whose findings and choices are open there, the latest first, as only they can withdraw them. */
export interface ReviewPart {
  scopeId: string;
  register: string;
  units: string[];
  changed: string[];
  givers: AgentId[];
}

/** Something besides threads agents have that the spec owner confirms before an action, such as an agent reviewing its own work. */
export interface ConfirmationNote {
  key: string;
  text: string;
  /** The text with the units it names, which the page shows as their chips; left out for a note naming none. */
  parts?: readonly UnitTextPart[];
}

/**
 * An action of the spec owner's refused until they confirm what it
 * concerns: stopping the agents on the threads it names, and each note;
 * for a move in the history, with the move as it is asked about, which
 * confirming it names, so that it goes where they were told.
 */
export class ConfirmationNeededError extends UserFacingError {
  constructor(
    readonly threads: readonly ConcernedThread[],
    readonly notes: readonly ConfirmationNote[],
    readonly asked: AskedMove | null = null,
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
   * A message in a thread, or, for `threadId` null, one opening a thread on
   * the register, on a unit of it or on itself; it sets the thread waiting
   * anew, assigned to `to`, or to none. `ask` is what it asks besides an
   * answer, null for nothing.
   */
  | { kind: "send message"; scopeId: string; register: string; threadId: string | null; to: AgentId | null; ask: Ask | null }
  /** A change of items, a signature, archiving a module or bringing one back, which concerns only the threads it leaves frozen. */
  | { kind: "change the project" }
  /** Parking or unparking the cascades of threads, which takes them from the agents that have them. */
  | { kind: "park or unpark"; threads: readonly ThreadPlace[] }
  | { kind: "assign"; key: string; agentId: AgentId }
  /** Giving the open Review request of a thread that does not wait for an agent to an agent, which sets the thread waiting on it. */
  | { kind: "assign review request"; place: ThreadPlace; agentId: AgentId }
  /** Taking an agent off a thread's list of workers, which ends its assignment to the thread, if any. */
  | { kind: "remove worker"; place: ThreadPlace; agentId: AgentId }
  /** Cancelling a thread's Review request, which ends the assignment of the agent that has the thread, if any. */
  | { kind: "cancel review request"; place: ThreadPlace }
  /** Archiving an agent, with what the Agents module asks the spec owner to confirm of it. */
  | { kind: "archive"; agentId: AgentId; asks: readonly ConfirmationNote[] };

/** `concerned`, then those of `held` a change leaves frozen, given by id. */
function withFrozen(concerned: readonly HeldThread[], held: readonly HeldThread[], frozen: ReadonlySet<string>): HeldThread[] {
  return [...concerned, ...held.filter(({ key, thread }) => frozen.has(thread.id) && !concerned.some((each) => each.key === key))];
}

/** For an action that leaves no thread frozen. */
const NONE: ReadonlySet<string> = new Set();

/** The key of the note on the open work resolving a thread closes. */
const OPEN_WORK = "open work";

/** The key of the note on an agent reviewing its own work. */
export const OWN_WORK = "review of own work";

const now = () => new Date().toISOString();

/** A time to compare with others: one that is not known, as after an import without thread times, comes before every known one. */
export const comparable = (time: string | null | undefined): string => time ?? "";

/** The warning that an agent would review its own work: of a thread, `inThread`, or of a register in a thread it opens. */
export function ownWorkText(agentLabel: string, inThread: boolean): string {
  return inThread
    ? `“${agentLabel}” made changes for this thread or took part in what it covers, so it would review its own work.`
    : `“${agentLabel}” took part in this register, so it would review its own work.`;
}

/**
 * The open project's threads waiting for an agent and the agents that have
 * them, kept beside the project through `keep`, so that no undo, redo or
 * step gone to changes either but with an import in place of the project;
 * with the agent of each module, the item versions agents wrote and the
 * thread each internal agent was started in. Every rule on what waits, who
 * has it and what an action concerns lives here.
 */
export class Desk {
  private record: DelegationRecord = EMPTY_RECORD;
  /** When each assignment's agent was last notified of its thread, and when it last read it, by assignment. */
  private readonly notified = new Map<string, string>();
  private readonly read = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly agentMessageListeners = new Set<(place: ThreadPlace, by: AgentId) => void>();
  private readonly answerListeners = new Set<(place: ThreadPlace) => void>();
  /** The agent that wrote each item version, by `itemId revision`, for the record's list of writers it was made from. */
  private writerIndex: { of: readonly Written[]; byVersion: Map<string, AgentId> } | null = null;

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

  /** The Review requests of a thread the spec owner cancelled, by message id. */
  readonly cancelledReviewsOf = (place: ThreadPlace): Set<string> => cancelledReviewsIn(this.record, place);

  /** What an open thread asks now; null for a thread the open project does not hold or one that is resolved. */
  asksOf(place: ThreadPlace): ThreadAsk | null {
    const thread = this.threadAt(place);
    return thread == null || thread.resolution != null ? null : threadAsks(thread, this.reviewAnswersOf(place), this.cancelledReviewsOf(place));
  }

  /** The Review request an open thread asks for a review from: its id; null while the thread asks for no review. */
  openReviewRequest(place: ThreadPlace): string | null {
    if (this.asksOf(place)?.kind !== "review") return null;
    return this.threadAt(place)!.messages.findLast((message) => message.author.kind === "person" && messageAsks(message) != null)?.id ?? null;
  }

  /**
   * The agent that last answered in a thread for work, not for a review: the
   * author of the last message written while its author had the thread for
   * that, or by which an agent took the thread for work the spec owner asked
   * of it elsewhere; null for none. A message of an agent that did not have
   * the thread, such as one correcting its Review answer, answers nothing.
   */
  lastAnswerer(place: ThreadPlace): AgentId | null {
    const thread = this.threadAt(place);
    if (thread == null) return null;
    const here = (each: ThreadPlace) => each.scopeId === place.scopeId && each.threadId === place.threadId;
    const taking = new Set(this.record.waits.flatMap((wait) => (here(wait) ? [wait.messageId] : [])));
    const [answers, cancelled] = [this.reviewAnswersOf(place), this.cancelledReviewsOf(place)];
    const assignments = this.record.assignments.filter(here);
    // Whether an agent wrote the message at `index` while it had the thread for work, by what the messages before it asked when it was given the thread.
    const forWork = (index: number, by: AgentId): boolean => {
      const at = comparable(thread.messages[index]!.at);
      return assignments.some(({ agentId, since, until, end }) => {
        if (agentId !== by || comparable(since) > at || (end != null && comparable(until) < at)) return false;
        const messages = thread.messages.slice(0, index).filter((message) => comparable(message.at) <= comparable(since));
        return threadAsks({ ...thread, messages }, answers, cancelled).kind !== "review";
      });
    };
    const { author } = thread.messages.findLast(({ id, author: by }, index) => by.kind === "agent" && (taking.has(id) || forWork(index, by.agentId))) ?? {};
    return author?.kind === "agent" ? author.agentId : null;
  }

  /** The open project's modules and its product level; none while no project is open. */
  scopes(): OpenScope[] {
    const project = this.project();
    return project == null ? [] : openScopes(project);
  }

  /** The archived modules of the open project, as `archivedScopes` gives them. */
  archivedScopes(): OpenScope[] {
    const project = this.project();
    return project == null ? [] : archivedScopes(project);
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

  /** A project opened, or an import in place of it was made, taken back or redone, with what is kept beside it. */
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
    const { writers } = this.record;
    // The last agent to write a version is the one that counts, as a later entry replaces an earlier one in the index.
    if (this.writerIndex?.of !== writers) this.writerIndex = { of: writers, byVersion: new Map(writers.map((written) => [`${written.itemId} ${written.revision}`, written.agentId])) };
    return this.writerIndex.byVersion.get(`${itemId} ${revision}`) ?? null;
  }

  /**
   * The agents that took part in a unit: wrote an item's current version,
   * removing it included, wrote the current version of an item a coverage
   * counts toward, or made the change an impact is on, which is its item's
   * current version.
   */
  takersOf(scope: Scope, unitId: string): AgentId[] {
    const state = scope.unitState(unitId);
    if (state == null) return [];
    const writer = (itemId: string): AgentId[] => {
      const version = scope.findLinked(itemId)?.version;
      const agentId = version == null ? null : this.writerOf(itemId, revisionOf(version));
      return agentId == null ? [] : [agentId];
    };
    return [...new Set(state.kind === "coverage" ? state.referencing.flatMap(writer) : writer(state.itemId))];
  }

  /** Whether an agent took part in a unit, as `takersOf` says. */
  tookPartIn(agentId: AgentId, scope: Scope, unitId: string): boolean {
    return this.takersOf(scope, unitId).includes(agentId);
  }

  /** The scope holding a unit of the open project; null for a unit no longer there. */
  holderOfUnit(unitId: string): OpenScope | null {
    const scopes = this.scopes();
    // The scope storing the unit's item holds it, if any does; only for a unit whose item none stores are all asked.
    const storing = scopes.length === 0 ? null : this.cascades.desk.live().storeOfItem(parseUnitId(unitId).itemId);
    const holder = storing == null ? null : scopes.find(({ store }) => store === storing);
    if (holder != null && holder.store.unitState(unitId) != null) return holder;
    return scopes.find(({ store }) => store.unitState(unitId) != null) ?? null;
  }

  /**
   * What a Review request in a thread may cover, part by part. For a thread
   * whose changes hold a unit (held): for each module and the product level,
   * in the order the project shows them, each register at the front of the
   * thread's cascade, as Cascades works it out, with every unit the cascade
   * holds there.
   * For any other thread on a register itself: every unit of the register.
   * For any other thread: nothing. Each part names what changed in it since
   * the thread's Review answers, as a review of only what changed counts it:
   * each unit that the latest of them to check it did not check as it is now,
   * or that has a finding or a choice open in the thread; nothing before the
   * first Review answer.
   */
  reviewParts(place: ThreadPlace): { held: boolean; parts: ReviewPart[] } {
    const { desk } = this.cascades;
    const thread = this.threadAt(place);
    if (thread == null) return { held: false, parts: [] };
    const answered = desk.reviewAnswerIds(place).length > 0;
    const checked = desk.checkedText(place);
    const notes = desk.openNotes(place).flatMap(({ id, agentId, body }) => (body.kind === "pointer" ? [] : [{ id, agentId, unitId: notedUnitId(body) }]));
    const noted = new Set(notes.map(({ unitId }) => unitId));
    /** One part, with the notes open there: those on its units, and those `also` names by id. */
    const part = (scopeId: string, register: string, units: string[], also: ReadonlySet<string> = new Set()): ReviewPart => ({
      scopeId,
      register,
      units,
      changed: answered ? units.filter((unitId) => noted.has(unitId) || checked.get(unitId) !== desk.coversNow(unitId)) : [],
      givers: [...new Set(notes.flatMap(({ id, agentId, unitId }) => (also.has(id) || units.includes(unitId) ? [agentId] : [])).reverse())],
    });
    const held = [...(desk.live().holdOf(thread.id)?.units ?? [])];
    if (held.length === 0) {
      if (thread.unitId != null) return { held: false, parts: [] };
      const { store } = this.scope(place.scopeId);
      return { held: false, parts: [part(place.scopeId, thread.register, store.registerUnits(thread.register).map(({ unitId }) => unitId))] };
    }
    const front = new Map(desk.work(place).front.map((line) => [`${line.scopeId}/${line.register}`, line]));
    const parts = this.scopes().flatMap(({ id, store }) => {
      const byRegister = new Map<string, string[]>();
      for (const [unitId, holder] of held) {
        const register = holder === store ? store.unitState(unitId)?.register : undefined;
        if (register != null) byRegister.set(register, [...(byRegister.get(register) ?? []), unitId]);
      }
      return store.workflow.registerIds.filter((register) => byRegister.has(register) && front.has(`${id}/${register}`)).map((register) => part(id, register, byRegister.get(register)!, new Set(front.get(`${id}/${register}`)!.notes.map(({ id: noteId }) => noteId))));
    });
    return { held: true, parts };
  }

  /** The units a review covers that a thread of a register asks for, or one still to be opened there: what its Review request covers, or every unit of the register. */
  askCovers({ scopeId, register }: RegisterAt, ask: Extract<Ask, { kind: "review" }>): string[] {
    return ask.covers != null ? [...ask.covers.units] : this.scope(scopeId).store.registerUnits(register).map(({ unitId }) => unitId);
  }

  /** The units a review a thread asks for is to check: those its Review request names, for a review of what changed, or every unit it covers; each still there. */
  askedUnits(place: ThreadPlace, ask: ThreadAsk): string[] {
    const register = this.threadAt(place)?.register;
    if (ask.kind !== "review" || register == null) return [];
    return (ask.units ?? this.askCovers({ scopeId: place.scopeId, register }, ask)).filter((unitId) => this.cascades.desk.coversNow(unitId) != null);
  }

  // Changes of state.

  /** The spec owner's message in a thread set it waiting; whatever waited in the thread before ends. Returns the wait. */
  setWaiting(scopeId: string, threadId: string, messageId: string): Wait {
    const at = now();
    const wait: Wait = { id: newId(), scopeId, threadId, messageId, since: at, ended: null };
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

  /**
   * Hand a waiting thread no agent has to an agent; what it failed with
   * before is no longer shown. Assigned for work, any ask but a Review
   * request, the agent joins the thread's workers: refused while it works
   * on another thread. A Review request asks it to check each unit as it is
   * now.
   */
  assign(key: string, agentId: AgentId): Assignment {
    const waiting = this.waitingThread(key);
    if (waiting.holder != null) throw new UserFacingError("An agent has that thread. Stop it first.");
    const place = { scopeId: waiting.scopeId, threadId: waiting.thread.id };
    if (waiting.ask.kind === "review") this.cascades.desk.noteReviewAsked(place, this.openReviewRequest(place)!, this.askedUnits(place, waiting.ask));
    else this.joinWorkers(place, agentId);
    const assignment: Assignment = { id: newId(), scopeId: waiting.scopeId, threadId: waiting.thread.id, agentId, since: now(), until: null, end: null };
    const { [threadKey({ scopeId: waiting.scopeId, threadId: waiting.thread.id })]: _shown, ...failures } = this.record.failures;
    this.save({ ...this.record, assignments: [...this.record.assignments, assignment], failures });
    return assignment;
  }

  /** End an assignment that goes on. */
  endAssignment(assignmentId: string, end: AssignmentEnd, failure: string | null = null): void {
    const assignment = this.record.assignments.find(({ id }) => id === assignmentId);
    if (assignment == null || assignment.end != null) return;
    const at = now();
    const failures = failure == null ? this.record.failures : { ...this.record.failures, [threadKey(assignment)]: { agentId: assignment.agentId, why: failure, at } };
    this.save({ ...this.record, assignments: this.record.assignments.map((kept) => (kept.id === assignmentId ? { ...kept, until: at, end } : kept)), failures });
  }

  /**
   * End each assignment that goes on to a thread the project now shows
   * resolved, or has no more: the state it comes with may be one from before
   * the agent was given the thread, and no agent has such a thread.
   */
  endOnClosed(): void {
    const open = new Set(this.scopes().flatMap(({ store }) => store.threads.flatMap(({ id, resolution }) => (resolution == null ? [id] : []))));
    for (const { id, end, threadId } of this.record.assignments) if (end == null && !open.has(threadId)) this.endAssignment(id, "stopped");
  }

  /** The agent that has a thread replied in it: the assignment ends, and the thread no longer waits. */
  answered(scopeId: string, threadId: string): void {
    const held = this.waitingIn(scopeId, threadId);
    if (held?.holder == null) return;
    this.endAssignment(held.holder.assignmentId, "replied");
    this.endWait(scopeId, threadId, "answered");
    for (const listener of this.answerListeners) listener({ scopeId, threadId });
  }

  /** The agent that has a thread replied in it, which ended its assignment: heard while the reply is being made. */
  onAnswered(listener: (place: ThreadPlace) => void): () => void {
    this.answerListeners.add(listener);
    return () => this.answerListeners.delete(listener);
  }

  /** The spec owner resolved a thread: it no longer waits, and its list of workers is emptied. */
  resolved(scopeId: string, threadId: string): void {
    this.endWait(scopeId, threadId, "resolved");
    const { [threadKey({ scopeId, threadId })]: _emptied, ...workers } = this.record.workers;
    if (_emptied != null) this.save({ ...this.record, workers });
  }

  // The workers of threads.

  /** The agents on a thread's list of workers, in the order they joined it. */
  workersOf(place: ThreadPlace): AgentId[] {
    return this.record.workers[threadKey(place)] ?? [];
  }

  /** Whether a thread's list of workers counts now: the thread is open and not parked. */
  private listCounts(place: ThreadPlace): boolean {
    const thread = this.threadAt(place);
    return thread != null && thread.resolution == null && !this.cascades.isParked(place);
  }

  /** The thread an agent works on: the open thread that is not parked whose list of workers holds it; null for none. */
  workingOn(agentId: AgentId): ThreadPlace | null {
    for (const [key, agents] of Object.entries(this.record.workers)) {
      if (!agents.includes(agentId)) continue;
      const place = parseThreadKey(key);
      if (this.listCounts(place)) return place;
    }
    return null;
  }

  /** The thread other than `place` an agent works on, which keeps it off any other thread's list of workers; null for none. */
  worksElsewhere(agentId: AgentId, place: ThreadPlace | null): ThreadPlace | null {
    const working = this.workingOn(agentId);
    return working == null || (place != null && threadKey(working) === threadKey(place)) ? null : working;
  }

  /** Put an agent on a thread's list of workers, if it is not on it: refused while it works on another thread, naming that thread. */
  joinWorkers(place: ThreadPlace, agentId: AgentId): void {
    const elsewhere = this.worksElsewhere(agentId, place);
    if (elsewhere != null) {
      throw new UserFacingError(unitText`That agent works on “${this.cascades.desk.namedThreadLabel(elsewhere)}” (thread ${elsewhere.threadId}), and an agent works on one thread at a time. The spec owner can take it off that thread's workers first.`);
    }
    const workers = this.workersOf(place);
    if (workers.includes(agentId)) return;
    this.save({ ...this.record, workers: { ...this.record.workers, [threadKey(place)]: [...workers, agentId] } });
  }

  /** Take an agent off a thread's list of workers; its changes stay in the thread. */
  removeWorker(place: ThreadPlace, agentId: AgentId): void {
    const key = threadKey(place);
    const workers = this.workersOf(place);
    if (!workers.includes(agentId)) throw new UserFacingError("That agent is not one of the thread's workers.");
    const { [key]: _all, ...others } = this.record.workers;
    const left = workers.filter((worker) => worker !== agentId);
    this.save({ ...this.record, workers: left.length === 0 ? others : { ...others, [key]: left } });
  }

  /**
   * Cancel the Review request an open thread asks for a review from: the
   * thread no longer asks for a review from it, and it shows that it was
   * cancelled and when. Whether the thread waits stays as it is.
   */
  cancelReview(place: ThreadPlace, messageId: string): void {
    if (this.openReviewRequest(place) !== messageId) throw new UserFacingError("That is not a Review request the thread still asks for a review from.");
    this.save({ ...this.record, cancelledReviews: [...this.record.cancelledReviews, { scopeId: place.scopeId, threadId: place.threadId, messageId, at: now() }] });
  }

  /** Withdraw a thread no agent has from waiting; it shows that it was withdrawn and when. */
  withdraw(key: string): void {
    const waiting = this.waitingThread(key);
    if (waiting.holder != null) throw new UserFacingError("An agent has that thread. Stop it before withdrawing the thread.");
    this.endWait(waiting.scopeId, waiting.thread.id, "withdrawn");
  }

  /** Auto-assign in a thread, as the record keeps it; null where it is off with nothing to say of it. */
  autoAssignIn(place: ThreadPlace): AutoAssignState | null {
    return this.record.autoAssign[threadKey(place)] ?? null;
  }

  /** Turn auto-assign on in an open thread, or off, with why when it turns itself off; null turns it off with nothing to say of it. */
  setAutoAssign(place: ThreadPlace, state: AutoAssignState | null): void {
    const thread = this.threadAt(place);
    if (thread == null || thread.resolution != null) throw new UserFacingError("That thread is no longer open.");
    this.keepAutoAssign(place, state);
  }

  /** The spec owner acted in a thread itself: why auto-assign stopped there, if it did, is let go of; auto-assign stays off. */
  attended(place: ThreadPlace): void {
    const state = this.autoAssignIn(place);
    if (state != null && "offBecause" in state) this.keepAutoAssign(place, null);
  }

  /** Have auto-assign, on in an open thread, send choices too, or stop at one. */
  setSendsChoices(place: ThreadPlace, sendsChoices: boolean): void {
    const state = this.autoAssignIn(place);
    if (state == null || "offBecause" in state) throw new UserFacingError("Auto-assign is off in that thread. Turn it on first.");
    this.setAutoAssign(place, { ...state, sendsChoices });
  }

  /** Keep that auto-assign sent the last message of a thread. */
  autoAssignSent(place: ThreadPlace): void {
    const { id } = this.threadAt(place)!.messages.at(-1)!;
    this.save({ ...this.record, sentByAutoAssign: [...this.record.sentByAutoAssign, id] });
  }

  private keepAutoAssign(place: ThreadPlace, state: AutoAssignState | null): void {
    const { [threadKey(place)]: _was, ...others } = this.record.autoAssign;
    this.save({ ...this.record, autoAssign: state == null ? others : { ...others, [threadKey(place)]: state } });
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

  /** The note on an agent a Review request would ask to review its own work, as `ownWorkAgents` says; none otherwise. */
  ownWorkNote(place: ThreadPlace | null, covered: readonly string[], agentId: AgentId | null, labelOf: (agentId: AgentId) => string): ConfirmationNote | null {
    if (agentId == null || !this.ownWorkAgents(place, covered).has(agentId)) return null;
    return { key: OWN_WORK, text: ownWorkText(labelOf(agentId), place != null) };
  }

  /**
   * The agents a Review request in a thread, or in one a register opens for
   * `place` null, would ask to review their own work: each agent that made
   * a change for the thread, and each that took part in a unit the request
   * covers; `holder`, when given, is the scope holding all of these.
   */
  ownWorkAgents(place: ThreadPlace | null, covered: readonly string[], holder?: Scope): Set<AgentId> {
    const changers = place == null ? [] : this.cascades.desk.cascade(place).writes.flatMap(({ by }) => (by.kind === "agent" ? [by.agentId] : []));
    const takers = covered.flatMap((unitId) => {
      const store = holder ?? this.holderOfUnit(unitId)?.store;
      return store == null ? [] : this.takersOf(store, unitId);
    });
    return new Set([...changers, ...takers]);
  }

  /**
   * What an action of the spec owner concerns, apart from the threads it
   * leaves frozen: the threads agents have whose wait it would end or set
   * waiting for another, whose cascade it parks or unparks, whose agent it
   * archives or whose Review request it cancels; an agent it assigns a review
   * of its own work; and what is still open in a thread it resolves. `actsIn`
   * are the threads it is an act in itself.
   */
  private concernedBy(action: SpecOwnerAction, labelOf: (agentId: AgentId) => string): { actsIn: readonly ThreadPlace[]; threads: HeldThread[]; notes: readonly ConfirmationNote[] } {
    const held = this.held();
    const heldIn = (place: ThreadPlace) => held.filter((waiting) => waiting.scopeId === place.scopeId && waiting.thread.id === place.threadId);
    switch (action.kind) {
      case "resolve thread": {
        const place = { scopeId: action.scopeId, threadId: action.threadId };
        const open = this.cascades.openNotesText(place);
        return { actsIn: [place], threads: heldIn(place), notes: open == null ? [] : [{ key: OPEN_WORK, text: String(open), parts: open.parts }] };
      }
      case "send message": {
        const { scopeId, threadId, to, ask } = action;
        const place = threadId == null ? null : { scopeId, threadId };
        const note = ask?.kind === "review" ? this.ownWorkNote(place, this.askCovers(action, ask), to, labelOf) : null;
        return { actsIn: place == null ? [] : [place], threads: place == null ? [] : heldIn(place).filter(({ holder }) => holder.agentId !== to), notes: note == null ? [] : [note] };
      }
      case "change the project":
        return { actsIn: [], threads: [], notes: [] };
      case "park or unpark":
        return { actsIn: action.threads, threads: held.filter((waiting) => action.threads.some(({ scopeId, threadId }) => waiting.scopeId === scopeId && waiting.thread.id === threadId)), notes: [] };
      case "assign": {
        const assigned = this.waitingThread(action.key);
        const place = { scopeId: assigned.scopeId, threadId: assigned.thread.id };
        const note = assigned.ask.kind === "review" ? this.ownWorkNote(place, this.askCovers(assigned, assigned.ask), action.agentId, labelOf) : null;
        return { actsIn: [place], threads: [], notes: note == null ? [] : [note] };
      }
      case "assign review request": {
        const { place, agentId } = action;
        const ask = this.asksOf(place);
        const note = ask?.kind === "review" ? this.ownWorkNote(place, this.askCovers({ scopeId: place.scopeId, register: this.threadAt(place)!.register }, ask), agentId, labelOf) : null;
        return { actsIn: [place], threads: [], notes: note == null ? [] : [note] };
      }
      case "archive":
        return { actsIn: [], threads: held.filter((waiting) => waiting.holder.agentId === action.agentId), notes: action.asks };
      case "remove worker":
        return { actsIn: [action.place], threads: heldIn(action.place).filter(({ holder }) => holder.agentId === action.agentId), notes: [] };
      case "cancel review request":
        return { actsIn: [action.place], threads: heldIn(action.place), notes: [] };
    }
  }

  /** The threads agents have among those a change would leave frozen, given by id. */
  heldAmong(frozen: ReadonlySet<string>): HeldThread[] {
    return this.held().filter(({ thread }) => frozen.has(thread.id));
  }

  /**
   * Let an action of the spec owner's be carried out: refused while it
   * concerns what `confirmed` does not name, each thread an agent has that it
   * would leave frozen, of those `frozen` gives by id, included. Once let, a
   * thread it is an act in no longer says why auto-assign stopped there, as
   * the spec owner is back at it. Returns the threads whose agents are to be
   * stopped for it.
   */
  check(action: SpecOwnerAction, confirmed: readonly string[], labelOf: (agentId: AgentId) => string, frozen: ReadonlySet<string> = NONE): HeldThread[] {
    const { actsIn, threads: concerned, notes } = this.concernedBy(action, labelOf);
    const threads = withFrozen(concerned, this.held(), frozen);
    if ([...threads, ...notes].some(({ key }) => !confirmed.includes(key))) throw this.confirmationNeeded(threads, frozen, notes);
    for (const place of actsIn) this.attended(place);
    return threads;
  }

  /**
   * Of the threads agents had, `held`, those the state the project now shows
   * in place of the one before concerns: each that no longer waits in it, as
   * it leaves it behind or resolved, or whose step that set it waiting it
   * takes back, and each it leaves frozen; every one
   * across an import in place of the project, which brings agents and threads
   * of its own.
   */
  concernedByShowing(held: readonly HeldThread[], acrossImport: boolean, frozen: ReadonlySet<string>): HeldThread[] {
    const waiting = new Set(this.waiting().map(({ key }) => key));
    const left = held.filter(({ key, scopeId, thread: { id, messageId } }) => acrossImport || !waiting.has(key) || this.threadAt({ scopeId, threadId: id })?.messages.some((message) => message.id === messageId) !== true);
    return withFrozen(left, held, frozen);
  }

  /** Asks the spec owner to confirm what an action concerns: threads agents have, those it leaves frozen, given by id, among them, and what the notes say. */
  confirmationNeeded(threads: readonly HeldThread[], frozen: ReadonlySet<string>, notes: readonly ConfirmationNote[], asked: AskedMove | null = null): ConfirmationNeededError {
    return new ConfirmationNeededError(threads.map((waiting) => ({ ...this.state(waiting), freezes: frozen.has(waiting.thread.id) })), notes, asked);
  }

  /** Every assignment, ended or not, for what threads show of who had them. */
  assignments(): readonly Assignment[] {
    return this.record.assignments;
  }
}
