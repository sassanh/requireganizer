import type { AgentId } from "agents/record";
import { PRODUCT_LEVEL_ID, type ProjectStore } from "modules";
import type { Store } from "store";
import type { Thread } from "workflow";

import { type AskKind, messageAsks, threadAsks } from "./annotations";
import type { DelegationRecord } from "./record";

/**
 * A thread waiting for an agent: from a message from the spec owner in a
 * thread on a unit or on a register until the agent that has it replies there,
 * or the spec owner withdraws it or resolves the thread. Asking for a register
 * to be updated or reviewed opens a thread of its own on that register.
 */
export interface WaitingThread {
  /** Names this wait and no other: another message of the spec owner's sets the thread waiting anew, under another key. */
  key: string;
  /** What it asks: what the spec owner's latest message in its thread asks. */
  kind: AskKind;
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

/**
 * Every thread waiting for an agent in the given scopes, in the order they
 * were set waiting, with the agent that has each. Whether a thread waits is
 * the record's alone, which no move in the history changes; a thread the
 * scopes do not hold, such as one an undo took away, is not shown.
 */
export function waitingThreads(scopes: readonly OpenScope[], record: DelegationRecord): WaitingThread[] {
  return record.waits.flatMap((wait): WaitingThread[] => {
    if (wait.ended != null) return [];
    const found = scopes.find(({ id }) => id === wait.scopeId);
    const thread = found?.store.threads.find(({ id }) => id === wait.threadId);
    if (found == null || thread == null) return [];
    const assignment = record.assignments.find((candidate) => candidate.until == null && candidate.scopeId === wait.scopeId && candidate.threadId === wait.threadId);
    return [
      {
        key: wait.id,
        kind: threadAsks(thread),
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

/** A thread on a register itself, which while an agent has it makes that register and those building on it read-only to every other agent. */
export const makesReadOnly = (waiting: WaitingThread): boolean => waiting.thread.unitId == null;

/**
 * Of the threads agents have, the thread on a register itself that makes a
 * register of a module read-only to all agents but its own: one on that register
 * or on a stage it builds on, directly or through other stages.
 */
export function readOnlyThread<Held extends HeldThread>(held: readonly Held[], store: Store, scopeId: string, register: string): Held | null {
  return held.find((waiting) => waiting.scopeId === scopeId && makesReadOnly(waiting) && (waiting.register === register || store.workflow.buildsOn(register, waiting.register))) ?? null;
}

/** Whether a thread asking for a register's update or review waits for an agent. */
function updateOrReviewWaits(scope: OpenScope, record: DelegationRecord, register: string): boolean {
  return waitingThreads([scope], record).some((waiting) => waiting.kind !== "message" && waiting.register === register);
}

/**
 * The stages the spec owner may ask, in one step from a complete register, to
 * be updated: each open stage building on it that is not complete, has no
 * thread asking for its update or its review waiting for an agent, and has
 * had no thread asking for its update answered since the complete register
 * last became complete.
 */
export function stagesToUpdateAfter(scope: OpenScope, record: DelegationRecord, register: string): string[] {
  const { store } = scope;
  if (!store.registerComplete(register)) return [];
  const completedAt = store.registerCompletedAt(register);
  // The register each answered wait asked to be updated, by the spec owner's message that set it waiting.
  const updated = (wait: DelegationRecord["waits"][number]): string | null => {
    const thread = store.threads.find(({ id }) => id === wait.threadId);
    const message = thread?.messages.find(({ id }) => id === wait.messageId);
    return thread != null && thread.unitId == null && message != null && messageAsks(message) === "update" ? thread.register : null;
  };
  return store.workflow.stagesBuildingOn(register).filter((later) => {
    if (store.isClosed(later) || store.registerComplete(later) || updateOrReviewWaits(scope, record, later)) return false;
    // When the complete register became complete is unknown, as after an import without signature times, no answer is known to have come after it.
    if (completedAt == null) return true;
    return !record.waits.some((wait) => wait.scopeId === scope.id && wait.ended?.how === "answered" && wait.ended.at > completedAt && updated(wait) === later);
  });
}

/** Why a register cannot be asked to be updated now; null when it can. */
export function updateAskProblem(scope: OpenScope, record: DelegationRecord, register: string): string | null {
  const label = scope.store.workflow.register(register).label;
  if (scope.store.isClosed(register)) return `${label} is closed.`;
  if (updateOrReviewWaits(scope, record, register)) return `A thread asking for the update or a review of ${label} already waits for an agent.`;
  return null;
}

/** Why a register cannot be asked to be reviewed now; null when it can. */
export function reviewAskProblem(scope: OpenScope, record: DelegationRecord, register: string): string | null {
  const { store } = scope;
  const label = store.workflow.register(register).label;
  if (store.isClosed(register)) return `${label} is closed.`;
  if (store.registerUnits(register).length === 0) return `${label} holds nothing to review.`;
  if (updateOrReviewWaits(scope, record, register)) return `A thread asking for the update or a review of ${label} already waits for an agent.`;
  return null;
}

/** Whether a review of a register asks for a proposal: its definition lets any of its units be signed in a set. */
export function reviewProposes(store: Store, register: string): boolean {
  const { items, coveragesAndImpacts } = store.workflow.register(register).signedInSet;
  return items || coveragesAndImpacts;
}

/** Whether a thread asks for a proposal: a thread asking for the review of a register whose review proposes. */
export function asksForProposal(store: Store, thread: Thread): boolean {
  return thread.unitId == null && threadAsks(thread) === "review" && reviewProposes(store, thread.register);
}

/** The rule every agent answering a review that proposes follows. */
export const PROPOSAL_RULE =
  "Give a finding on every unit that breaks a published rule that applies to it, and a choice on every unit that makes a choice the items it rests on leave open to more than one reasonable answer, naming that choice; every other unit that can be signed in a set, and that your reply's changes do not touch, is proposed for the spec owner to sign in one act.";

/** What the spec owner's message asking for a register to be updated or reviewed says, a review of a register whose review proposes asking for a proposal too. */
export function askText(kind: "update" | "review", registerLabel: string, proposes: boolean): string {
  if (kind === "update") {
    return `Update ${registerLabel}: write it from scratch, carry into it what changed in the stages it builds on, or make the change I ask for in this thread, following the published rules of each kind of item it holds.`;
  }
  return proposes
    ? `Review ${registerLabel}: check each of its units against the published rules that apply to it, give a finding for each rule a unit breaks, and name on each unit the choice that is mine to decide, so that I can sign the rest in one act.`
    : `Review ${registerLabel}: check each of its units against the published rules that apply to it, and give a finding for each rule a unit breaks.`;
}

/** What a waiting thread asks, in one line, such as "Update Requirements" or "Thread on REQ-04", after `scopeLabel`, the name people read its module or the product level by, if any. */
export function threadSummary(waiting: WaitingThread, store: Store, scopeLabel: string | null): string {
  const register = store.workflow.isRegister(waiting.register) ? store.workflow.register(waiting.register).label : waiting.register;
  const where = scopeLabel == null ? "" : `${scopeLabel}: `;
  switch (waiting.kind) {
    case "update":
      return `${where}Update ${register}`;
    case "review":
      return `${where}Review ${register}`;
    case "message": {
      const { unitId } = waiting.thread;
      if (unitId == null) return `${where}Thread on ${register}`;
      return `${where}Thread on ${store.unitState(unitId) == null ? `a removed unit of ${register}` : store.unitLabel(unitId)}`;
    }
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
  switch (waiting.kind) {
    case "message":
      return `The spec owner assigned you a thread${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, then answer the spec owner's last message with reply_to_thread${scopeArgument}, or with write_items${scopeArgument} and its answers. ${cannot}`;
    case "update":
      return `The spec owner assigned you a thread asking to update a register${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, the rules of the register's kinds of item with get_register_rules (register ${waiting.register})${scopeArgument}, its items and those of the stages it builds on, if it is a stage, with get_items${scopeArgument}. Update the register with write_items${scopeArgument}, then answer the thread with a reply, in the answers of your last write or with reply_to_thread. ${cannot}`;
    case "review": {
      const read = `The spec owner assigned you a thread asking to review a register${where}: ${summary}. Read thread ${thread} with get_thread${scopeArgument}, the rules of the register's kinds of item with get_register_rules (register ${waiting.register})${scopeArgument} and its units with get_items${scopeArgument}.`;
      return reviewProposes(store, waiting.register)
        ? `${read} Answer the thread with reply_to_thread${scopeArgument}, giving findings and choices. ${PROPOSAL_RULE} ${cannot}`
        : `${read} Answer the thread with reply_to_thread${scopeArgument}, giving a finding for each unit that breaks a published rule that applies to it: the unit, the rule as published, and how the unit breaks it. ${cannot}`;
    }
  }
}
