import type { AgentId } from "agents/record";
import { isParked, resolvedWhileParked, type ThreadPlace } from "cascades";
import { PRODUCT_LEVEL_ID, type ProjectStore } from "modules";
import type { Store } from "store";
import type { Thread } from "workflow";

import { type Ask, messageAsks, type ThreadAsk } from "./annotations";
import type { DelegationRecord } from "./record";

/**
 * A thread waiting for an agent: from a message from the spec owner in a
 * thread on a unit or on a register until the agent that has it replies there,
 * or the spec owner withdraws it or resolves the thread. Asking for a register
 * to be updated, or for a register's review, opens a thread of its own on
 * that register.
 */
export interface WaitingThread {
  /** Names this wait and no other: another message of the spec owner's sets the thread waiting anew, under another key. */
  key: string;
  /** What it asks now. */
  ask: ThreadAsk;
  /** The module's or the product level's id. */
  scopeId: string;
  register: string;
  /** Its thread, the unit the thread is on or null for its register itself, and the message that set it waiting. */
  thread: { id: string; unitId: string | null; messageId: string };
  /** When the spec owner's message set it waiting. */
  since: string;
  /** The agent that has it, by its assignment, and since when; null while no agent has it. */
  holder: { assignmentId: string; agentId: AgentId; since: string } | null;
}

/** A waiting thread an agent has. */
export type HeldThread = WaitingThread & { holder: NonNullable<WaitingThread["holder"]> };

/** A module or the product level of the open project, as agents work on it and the threads waiting for an agent are read from it. */
export interface OpenScope {
  id: string;
  /** The module's name while the project has modules; null for the product level, which its id alone names, and for the one module while the project has none. */
  name: string | null;
  store: Store;
}

/**
 * What of a project agents work on and waiting threads are read from, in
 * the order the page lists them: while the project has modules, its product
 * level and each listed module; else its one module.
 */
export function openScopes(project: ProjectStore): OpenScope[] {
  const modules = project.listedModules.map((entry) => ({ id: entry.id, name: project.modulesEnabled ? entry.name : null, store: entry.content }));
  return project.modulesEnabled ? [{ id: PRODUCT_LEVEL_ID, name: null, store: project.productLevel }, ...modules] : modules;
}

/** A module or the product level as agents read it named: by its id, which tools take, and a module by its name too. */
export type ScopeName = Pick<OpenScope, "id" | "name">;

/** An open scope as agents read it named, as `ScopeName` names it. */
export function scopeName({ id, name }: OpenScope): ScopeName {
  return { id, name };
}

/** A module or the product level as a text to an agent names it: by its id, and a module by its name too. */
export function scopeText({ id, name }: OpenScope): string {
  return name == null ? `scope ${JSON.stringify(id)}` : `scope ${JSON.stringify(id)} (module “${name}”)`;
}

/** The replies of a thread that are Review answers, by message id, as Cascades keeps them. */
export type ReviewAnswersOf = (place: ThreadPlace) => ReadonlySet<string>;

const MESSAGE: ThreadAsk = { kind: "message" };

/**
 * What a thread asks now, from the spec owner's latest message asking
 * something besides an answer: an update, until an agent replies after it;
 * a review, until an agent's Review answer after it; that it be unparked,
 * while it is parked. An answer to the spec owner's message otherwise.
 */
export function threadAsks(thread: Thread, reviewAnswers: ReadonlySet<string>): ThreadAsk {
  const index = thread.messages.findLastIndex((message) => message.author.kind === "person" && messageAsks(message) != null);
  if (index < 0) return MESSAGE;
  const ask = messageAsks(thread.messages[index]!)!;
  const later = thread.messages.slice(index + 1);
  switch (ask.kind) {
    case "update":
      return later.some(({ author }) => author.kind === "agent") ? MESSAGE : ask;
    case "review":
      return later.some(({ id }) => reviewAnswers.has(id)) ? MESSAGE : ask;
    case "unpark":
      return isParked(thread) ? ask : MESSAGE;
  }
}

/**
 * Every thread waiting for an agent in the given scopes, in the order they
 * were set waiting, with the agent that has each. Whether a thread waits is
 * the record's alone, which no move in the history changes; a thread the
 * scopes do not hold, such as one an undo took away, is not shown.
 */
export function waitingThreads(scopes: readonly OpenScope[], record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf): WaitingThread[] {
  return record.waits.flatMap((wait): WaitingThread[] => {
    if (wait.ended != null) return [];
    const found = scopes.find(({ id }) => id === wait.scopeId);
    const thread = found?.store.threads.find(({ id }) => id === wait.threadId);
    if (found == null || thread == null) return [];
    const assignment = record.assignments.find((candidate) => candidate.until == null && candidate.scopeId === wait.scopeId && candidate.threadId === wait.threadId);
    return [
      {
        key: wait.id,
        ask: threadAsks(thread, reviewAnswersOf({ scopeId: found.id, threadId: thread.id })),
        scopeId: found.id,
        register: thread.register,
        thread: { id: thread.id, unitId: thread.unitId, messageId: wait.messageId },
        since: wait.since,
        holder: assignment == null ? null : { assignmentId: assignment.id, agentId: assignment.agentId, since: assignment.since },
      },
    ];
  });
}

export const isHeld = (waiting: WaitingThread): waiting is HeldThread => waiting.holder != null;

/** Whether a thread on a register asking for its update or its review waits for an agent. */
function updateOrReviewWaits(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): boolean {
  return waitingThreads([scope], record, reviewAnswersOf).some(({ ask, register: asked, thread }) => (ask.kind === "update" || ask.kind === "review") && thread.unitId == null && asked === register);
}

/**
 * Whether a stage counts as updated since `since`: an agent replied after
 * it in a thread on the stage opened by asking for its update, which is
 * neither parked nor resolved while parked.
 */
function updatedSince(store: Store, stage: string, since: string): boolean {
  return store.threads.some((thread) => {
    if (thread.unitId != null || thread.register !== stage || thread.messages[0] == null || messageAsks(thread.messages[0])?.kind !== "update") return false;
    if (isParked(thread) || resolvedWhileParked(thread)) return false;
    return thread.messages.some(({ author, at }) => author.kind === "agent" && (at ?? "") > since);
  });
}

/**
 * The stages the spec owner may ask, in one step from a complete register, to
 * be updated: each stage building on it that is not complete, has no
 * thread on it asking for its update or its review waiting for an agent,
 * and has not counted as updated since the complete register last became
 * complete.
 */
export function stagesToUpdateAfter(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string[] {
  const { store } = scope;
  if (!store.registerComplete(register)) return [];
  const completedAt = store.registerCompletedAt(register);
  return store.workflow.stagesBuildingOn(register).filter((later) => {
    if (store.registerComplete(later) || updateOrReviewWaits(scope, record, reviewAnswersOf, later)) return false;
    // When the complete register became complete is unknown, as after an import without signature times, no reply is known to have come after it.
    return completedAt == null || !updatedSince(store, later, completedAt);
  });
}

/** Why a register cannot be asked to be updated now; null when it can. */
export function updateAskProblem(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string | null {
  const label = scope.store.workflow.register(register).label;
  if (updateOrReviewWaits(scope, record, reviewAnswersOf, register)) return `A thread asking for the update or a review of ${label} already waits for an agent.`;
  return null;
}

/** Why a register cannot be asked to be reviewed in a thread of its own now; null when it can. */
export function reviewAskProblem(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string | null {
  const { store } = scope;
  const label = store.workflow.register(register).label;
  if (store.registerUnits(register).length === 0) return `${label} holds nothing to review.`;
  if (updateOrReviewWaits(scope, record, reviewAnswersOf, register)) return `A thread asking for the update or a review of ${label} already waits for an agent.`;
  return null;
}

/** Whether a review of a register asks for a proposal: its definition lets any of its units be signed in a set. */
export function reviewProposes(store: Store, register: string): boolean {
  const { items, coveragesAndImpacts } = store.workflow.register(register).signedInSet;
  return items || coveragesAndImpacts;
}

/** The rule every agent answering a review that proposes follows. */
export const PROPOSAL_RULE =
  "Give a finding on every unit that breaks a published rule that applies to it, and a choice on every unit that makes a choice the items it rests on leave open to more than one reasonable answer, naming that choice; every other unit that can be signed in a set, and that your changes for the thread do not touch, is proposed for the spec owner to sign in one act.";

/**
 * What the spec owner's message asking for something besides an answer
 * says: the update of a register, by its label; a review of a register in a
 * thread of its own, of everything a thread is on, or of what changed, `count`
 * units; that a parked thread be unparked. A review that proposes asks for a
 * proposal too.
 */
export function askText(ask: Ask, registerLabel: string, proposes: boolean, inThread: boolean): string {
  const signRest = proposes ? ", and name on each unit the choice that is mine to decide, so that I can sign the rest in one act" : "";
  switch (ask.kind) {
    case "update":
      return `Update ${registerLabel}: write it from scratch, carry into it what changed in the stages it builds on, or make the change I ask for in this thread, following the published rules of each kind of item it holds.`;
    case "review": {
      const what = ask.units != null ? `what changed since your last review, ${ask.units.length} ${ask.units.length === 1 ? "unit" : "units"}` : inThread ? "everything this thread is on" : registerLabel;
      return `Review ${what}: check each unit against the published rules that apply to it, give a finding for each rule a unit breaks${signRest}.`;
    }
    case "unpark":
      return "Unpark this thread: items it changed were changed again since it was parked. Give each of them a new change, keep or change the others, and unpark it in one write.";
  }
}

/** What decides how a thread is summed up: what it asks, its register, and the unit it is on. */
export type SummedThread = Pick<WaitingThread, "register"> & { ask: Pick<ThreadAsk, "kind">; thread: Pick<WaitingThread["thread"], "unitId"> };

/** What a waiting thread asks, in one line, such as "Update Requirements" or "Thread on REQ-04", after `scopeLabel`, the name people read its module or the product level by, if any. */
export function threadSummary(waiting: SummedThread, store: Store, scopeLabel: string | null): string {
  const register = store.workflow.isRegister(waiting.register) ? store.workflow.register(waiting.register).label : waiting.register;
  const where = scopeLabel == null ? "" : `${scopeLabel}: `;
  const { unitId } = waiting.thread;
  const on = unitId == null ? register : store.unitState(unitId) == null ? `a removed unit of ${register}` : store.unitLabel(unitId);
  switch (waiting.ask.kind) {
    case "update":
      return `${where}Update ${register}`;
    case "review":
      return `${where}Review ${on}`;
    case "unpark":
      return `${where}Unpark the thread on ${on}`;
    case "message":
      return `${where}Thread on ${on}`;
  }
}

/**
 * What an agent is asked to do with a thread assigned to it, in `scope`,
 * naming the thread, the assignment's id it passes back and the scope its
 * calls take.
 */
export function assignmentPrompt(waiting: HeldThread, summary: string, scope: OpenScope): string {
  const { store } = scope;
  const where = ` in ${scopeText(scope)}`;
  const scopeArgument = ` with scope: ${JSON.stringify(scope.id)}`;
  const thread = waiting.thread.id;
  const cannot = `If you cannot answer it, call report_cannot_answer with id: ${JSON.stringify(waiting.holder.assignmentId)}.`;
  switch (waiting.ask.kind) {
    case "message":
      return `The spec owner assigned you a thread${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, then answer the spec owner's last message with reply_to_thread${scopeArgument}, or with write_items${scopeArgument} for this thread and its reply. ${cannot}`;
    case "update":
      return `The spec owner assigned you a thread asking to update a register${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, the rules of the register's kinds of item with get_register_rules (register ${waiting.register})${scopeArgument}, its items and those of the stages it builds on, if it is a stage, with get_items${scopeArgument}. Update the register with write_items${scopeArgument} for this thread, then reply in the thread, in the reply of your last write or with reply_to_thread. ${cannot}`;
    case "review": {
      const read = `The spec owner assigned you a thread asking for a review${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, which names what to review under asks, the rules of the register's kinds of item with get_register_rules (register ${waiting.register})${scopeArgument} and its units with get_items${scopeArgument}.`;
      return reviewProposes(store, waiting.register)
        ? `${read} Answer the thread with a Review answer: reply_to_thread${scopeArgument} with answer: "review", giving findings and choices. ${PROPOSAL_RULE} ${cannot}`
        : `${read} Answer the thread with a Review answer: reply_to_thread${scopeArgument} with answer: "review", giving a finding for each unit that breaks a published rule that applies to it: the unit, the rule as published, and how the unit breaks it. ${cannot}`;
    }
    case "unpark":
      return `The spec owner assigned you a parked thread to unpark${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, and its parked changes with get_parked_changes${scopeArgument}. Then unpark it with unpark_thread${scopeArgument}, in one write: give a new change for each conflicting item, keep or change each other one, and reply. ${cannot}`;
  }
}
