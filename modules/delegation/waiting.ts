import type { AgentId } from "agents/record";
import { isParked, resolvedWhileParked, type ThreadPlace } from "cascades";
import { archivedModules, PRODUCT_LEVEL_ID, type ProjectStore } from "modules";
import type { Store } from "store";
import type { Thread } from "workflow";

import { type Ask, messageAsks, type ReviewCovers, type ThreadAsk } from "./annotations";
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
  /** When the spec owner's message set it waiting; null where that is not known. */
  since: string | null;
  /** The agent that has it, by its assignment, and since when, null where that is not known; null while no agent has it. */
  holder: { assignmentId: string; agentId: AgentId; since: string | null } | null;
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

/** The archived modules of the project, which agents neither read nor work on: read only to name an item of one where something names it already. */
export function archivedScopes(project: ProjectStore): OpenScope[] {
  return archivedModules(project).map(({ id, name, content }) => ({ id, name, store: content }));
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

/** The Review requests of a thread the spec owner cancelled, by message id, as the record keeps them. */
export function cancelledReviewsIn(record: DelegationRecord, place: ThreadPlace): Set<string> {
  return new Set(record.cancelledReviews.flatMap(({ scopeId, threadId, messageId }) => (scopeId === place.scopeId && threadId === place.threadId ? [messageId] : [])));
}

/**
 * What a thread asks now, from the spec owner's latest message asking
 * something besides an answer: an update, until an agent replies after it;
 * a review, until an agent's Review answer after it or until the spec owner
 * cancels it; that it be unparked, while it is parked. An answer to the
 * spec owner's message otherwise.
 */
export function threadAsks(thread: Thread, reviewAnswers: ReadonlySet<string>, cancelledReviews: ReadonlySet<string>): ThreadAsk {
  const index = thread.messages.findLastIndex((message) => message.author.kind === "person" && messageAsks(message) != null);
  if (index < 0) return MESSAGE;
  const ask = messageAsks(thread.messages[index]!)!;
  const later = thread.messages.slice(index + 1);
  switch (ask.kind) {
    case "update":
      return later.some(({ author }) => author.kind === "agent") ? MESSAGE : ask;
    case "review":
      return cancelledReviews.has(thread.messages[index]!.id) || later.some(({ id }) => reviewAnswers.has(id)) ? MESSAGE : ask;
    case "unpark":
      return isParked(thread) ? ask : MESSAGE;
  }
}

/**
 * Every thread waiting for an agent in the given scopes, in the order they
 * were set waiting, with the agent that has each. The record alone keeps the
 * waits, and no move in the history changes them; a thread the scopes do not
 * hold, such as one an undo took away, or hold resolved, such as one resolved
 * in the step gone to, does not wait while that is so. Everything that reads
 * whether a thread waits, or which agent has it, reads it here.
 */
export function waitingThreads(scopes: readonly OpenScope[], record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf): WaitingThread[] {
  return record.waits.flatMap((wait): WaitingThread[] => {
    if (wait.ended != null) return [];
    const found = scopes.find(({ id }) => id === wait.scopeId);
    const thread = found?.store.threads.find(({ id }) => id === wait.threadId);
    if (found == null || thread == null || thread.resolution != null) return [];
    const assignment = record.assignments.find((candidate) => candidate.end == null && candidate.scopeId === wait.scopeId && candidate.threadId === wait.threadId);
    return [
      {
        key: wait.id,
        ask: threadAsks(thread, reviewAnswersOf({ scopeId: found.id, threadId: thread.id }), cancelledReviewsIn(record, { scopeId: found.id, threadId: thread.id })),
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

/** Whether a thread opened from a register to ask for its update or its review waits for an agent, whatever it asks now. */
function updateOrReviewWaits(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): boolean {
  return waitingThreads([scope], record, reviewAnswersOf).some(({ register: asked, thread }) => {
    if (asked !== register || thread.unitId != null) return false;
    const first = scope.store.threads.find(({ id }) => id === thread.id)?.messages[0];
    const opened = first == null ? null : messageAsks(first)?.kind;
    return opened === "update" || opened === "review";
  });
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
 * Why a register cannot be asked for in a thread of its own now, for its
 * update or its review: it is closed to new threads, or a thread opened from
 * it to ask for either waits for an agent already. Null when it can.
 */
export function registerAskProblem(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string | null {
  const { store } = scope;
  const closed = store.threadClosed(null, register, "new threads");
  if (closed != null) return closed;
  if (!updateOrReviewWaits(scope, record, reviewAnswersOf, register)) return null;
  return `A thread opened to ask for the update or the review of ${store.registerLabel(register)} already waits for an agent.`;
}

/**
 * The stages the spec owner may ask, in one step from a complete register, to
 * be updated: each stage building on it that is not complete, can be asked
 * for in a thread of its own, and has not counted as updated since the
 * complete register last became complete.
 */
export function stagesToUpdateAfter(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string[] {
  const { store } = scope;
  if (!store.registerComplete(register)) return [];
  const completedAt = store.registerCompletedAt(register);
  return store.workflow.stagesBuildingOn(register).filter((later) => {
    if (store.registerComplete(later) || registerAskProblem(scope, record, reviewAnswersOf, later) != null) return false;
    // When the complete register became complete is unknown, as after an import without signature times, no reply is known to have come after it.
    return completedAt == null || !updatedSince(store, later, completedAt);
  });
}

/** Why a register cannot be asked to be reviewed in a thread of its own now; null when it can: as `registerAskProblem` says, and a register of another register kind than a stage only while it holds a unit. */
export function reviewAskProblem(scope: OpenScope, record: DelegationRecord, reviewAnswersOf: ReviewAnswersOf, register: string): string | null {
  const { store } = scope;
  if (!store.workflow.isStage(register) && store.registerUnits(register).length === 0) return `${store.registerLabel(register)} holds nothing to review.`;
  return registerAskProblem(scope, record, reviewAnswersOf, register);
}

/** Whether a review of a register asks for a proposal: its definition lets any of its units be signed in a set. */
export function reviewProposes(store: Store, register: string): boolean {
  const { items, coveragesAndImpacts } = store.workflow.register(register).signedInSet;
  return items || coveragesAndImpacts;
}

/** The rule every agent answering a review that proposes follows. */
export const PROPOSAL_RULE =
  "Give a finding on every unit that breaks a published rule that applies to it, and a choice on every unit that makes a choice the items it rests on leave open to more than one reasonable answer, naming that choice; every other unit that your changes for the thread do not touch and that can be signed in a set, as things are or once the units proposed with it are signed, is proposed for the spec owner to sign in one act; a unit that could be signed only once a unit with a finding or a choice is signed is not.";

/** What every agent working on a thread is told of the registers it marks done. */
export const DONE_RULE =
  "Mark done each register where your work for the thread is done, with nothing more to change there, whether you changed all, some or none of what is out of date, not covered or found there: only that tells the spec owner the register is ready for review. It may be a register at the thread's cascade's front, as get_thread gives it under front, one you can write in that the front leaves out because its items can rest on something the cascade holds unsigned in another register, one with a finding or a choice open in the thread, or one your write changes. It answers every finding and choice open there, so say in the reply why anything they are on can stay as it is. Don't mark a register where work is left, or where you leave a choice to the spec owner, but do mark the others you finished. Mark none in a reply that asks the spec owner anything else. The mark belongs to this thread's cascade alone, and the register needs work again once you change something there without marking it, something there goes out of date or is left uncovered, or a review finds something or leaves a finding or a choice open.";

/** What every agent answering a review is told of the findings and choices it gave before. */
export const WITHDRAW_RULE = "Withdraw, by its id, each finding and choice you gave that is open in the thread and no longer holds: one you leave open says it still holds.";

/** Whether a review of these registers asks for a proposal: the definition of any of them lets any of its units be signed in a set. */
export function reviewProposesAny(store: Store, registers: readonly string[]): boolean {
  return registers.some((register) => store.workflow.isRegister(register) && reviewProposes(store, register));
}

/** What a Review request in a thread whose changes hold a unit covers, as a text names it, such as "Domain model and Requirements of the module “Cascades”". */
export function coveredText(scopes: readonly OpenScope[], covers: ReviewCovers): string {
  const scope = scopes.find(({ id }) => id === covers.scopeId);
  if (scope == null) return "a module or the product level no longer open";
  const registers = covers.registers.map((register) => (scope.store.workflow.isRegister(register) ? scope.store.workflow.register(register).label : register)).join(" and ");
  return `${registers} of ${scope.name != null ? `the module “${scope.name}”` : scope.id === PRODUCT_LEVEL_ID ? "the product level" : "the project"}`;
}

/** How many units, as a text says it. */
function unitCount(count: number): string {
  return `${count} ${count === 1 ? "unit" : "units"}`;
}

/**
 * What the spec owner's message asking for something besides an answer
 * says: the update of a register, by its label; a review of every unit of a
 * register, or of what a thread's changes hold in `covered`, and of only
 * what changed, `count` units; that a parked thread be unparked. A review
 * that proposes asks for a proposal too.
 */
export function askText(ask: Ask, registerLabel: string, proposes: boolean, covered: string | null): string {
  const signRest = proposes ? ", and name on each unit the choice that is mine to decide, so that I can sign the rest in one act" : "";
  switch (ask.kind) {
    case "update":
      return `Update ${registerLabel}: write it from scratch, carry into it what changed in the stages it builds on, or make the change I ask for in this thread, following the published rules of each kind of item it holds.`;
    case "review": {
      const of = covered == null ? registerLabel : `what this thread's changes hold in ${covered}`;
      const what = ask.units == null ? of : `${of}, only what changed since it was last reviewed: ${unitCount(ask.units.length)}`;
      return `Review ${what}: check each unit against the published rules that apply to it, give a finding for each rule a unit breaks${signRest}.`;
    }
    case "unpark":
      return "Unpark this thread: items it changed were changed again since it was parked. Give each of them a new change, keep or change the others, and unpark it in one write.";
  }
}

/** The spec owner's message asking for something besides an answer, as a thread keeps it: what `askText` says, then their own message, if any, after a blank line. */
export function askMessage(asked: string, own: string): string {
  const added = own.trim();
  return added === "" ? asked : `${asked}\n\n${added}`;
}

/** The spec owner's own message in a message `askMessage` wrote: all after its first blank line, which what `askText` says never holds; empty for none. */
export function ownMessageOf(text: string): string {
  const at = text.indexOf("\n\n");
  return at < 0 ? "" : text.slice(at + 2);
}

/**
 * What a Review request asks to have checked, as an agent reads it: the
 * units get_thread lists under units. For a review of what changed, every
 * other unit the review covers stays as the latest Review answer that checked
 * it left it; for a review of everything, they are every unit the review covers:
 * what the thread's changes hold in `covered`, or every unit of the
 * thread's register for null.
 */
export function reviewOfText(ask: Extract<Ask, { kind: "review" }>, covered: string | null): string {
  const of = covered == null ? "the thread's register" : `what this thread's changes hold in ${covered}`;
  if (ask.units != null) {
    return `a review of only what changed in ${of}: the ${ask.units.length === 1 ? "unit" : `${ask.units.length} units`} under units, each not checked by any Review answer, changed since the latest one that checked it was given to its agent, or with a finding or choice open in the thread; every other unit of it stays as it was last checked`;
  }
  return covered == null ? "a review of everything: every unit of the register" : `a review of everything ${of}: the ${unitCount(ask.covers?.units.length ?? 0)} under units, and nothing else`;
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
export function assignmentPrompt(waiting: HeldThread, summary: string, scope: OpenScope, scopes: readonly OpenScope[]): string {
  const { store } = scope;
  const where = ` in ${scopeText(scope)}`;
  const scopeArgument = ` with scope: ${JSON.stringify(scope.id)}`;
  const thread = waiting.thread.id;
  const cannot = `If you cannot answer it, call report_cannot_answer with id: ${JSON.stringify(waiting.holder.assignmentId)}.`;
  switch (waiting.ask.kind) {
    case "message":
      return `The spec owner assigned you a thread${where}: ${summary}. Read thread ${thread} with get_thread, then answer the spec owner's last message with reply_to_thread, or with write_items${scopeArgument} for this thread and its reply. ${cannot}`;
    case "update":
      return `The spec owner assigned you a thread asking to update a register${where}: ${summary}. Read thread ${thread} with get_thread, the rules of the register's kinds of item with get_register_rules (register ${waiting.register})${scopeArgument}, its items and those of the stages it builds on, if it is a stage, with get_items${scopeArgument}. Update the register with write_items${scopeArgument} for this thread, then reply in the thread, in the reply of your last write or with reply_to_thread. ${cannot}`;
    case "review": {
      const { covers } = waiting.ask;
      const reviewed = covers == null ? scope : (scopes.find(({ id }) => id === covers.scopeId) ?? scope);
      const registers = covers == null ? [waiting.register] : covers.registers;
      const reviewedArgument = ` with scope: ${JSON.stringify(reviewed.id)}`;
      const read = `The spec owner assigned you a thread asking for a review${where}: ${summary}. It asks for ${reviewOfText(waiting.ask, covers == null ? null : coveredText(scopes, covers))}. Read thread ${thread} with get_thread, which names what to review under asks, the rules of the kinds of item of ${registers.map((register) => `register ${register}`).join(" and ")} with get_register_rules${reviewedArgument} and the units with get_items${reviewedArgument}.`;
      return reviewProposesAny(reviewed.store, registers)
        ? `${read} Answer the thread with a Review answer: reply_to_thread with answer: "review", giving findings and choices. ${PROPOSAL_RULE} ${WITHDRAW_RULE} ${cannot}`
        : `${read} Answer the thread with a Review answer: reply_to_thread with answer: "review", giving a finding for each unit that breaks a published rule that applies to it: the unit, the rule as published, and how the unit breaks it. ${WITHDRAW_RULE} ${cannot}`;
    }
    case "unpark":
      return `The spec owner assigned you a parked thread to unpark${where}: ${summary}. Read thread ${thread} with get_thread, and its parked changes with get_parked_changes. Then unpark it with unpark_thread, in one write: give a new change for each conflicting item, keep or change each other one, and reply. ${cannot}`;
  }
}
