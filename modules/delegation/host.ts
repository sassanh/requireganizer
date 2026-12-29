import type { AgentId, AgentsHost, AgentView, CallingAgent, ShownImage } from "agents";
import type { CascadesHost, NamedScopes, NamedThread, ParkRequest, ThreadPlace } from "cascades";
import { EXITS_GOING_THROUGH, FrontAsk, frontLabel, frontRows, isParked, parseThreadKey, threadKey, unitSigned, updateRequest } from "cascades";
import type { AskedMove, ChangeKind, FocusPlace, HistoryAction, StepAuthor } from "history";
import { base64Of } from "lib/base64";
import { getUserFacingErrorMessage, joinedUnitText, unitText, type UnitText, UserFacingError } from "lib/errors";
import { namedScopes } from "modules";
import type { ProjectSession, StateCheck } from "project-session";
import { importKey, type ProjectState } from "storage";
import type { Store } from "store";
import { imageTypeOf, textOf, type Thread } from "workflow";

import { type Ask, asksAnnotation, messageAsks, type ReviewCovers } from "./annotations";
import { CHOICE_IF_KNOWN, nextAsk } from "./autoAssign";
import { type TakeContext, whyCannotTake } from "./availability";
import { choicesFor } from "./choices";
import { type ConfirmationNote, ConfirmationNeededError, Desk, type SpecOwnerAction, type WaitingThreadState } from "./desk";
import { FINGERPRINT_RULE } from "./interface/fingerprintIndex";
import { replyRulesText } from "./interface/replyRules";
import { type AgentInterfaceAddition, agentToolChange, agentToolDescriptions, callAgentTool, type AgentWork, textFileAnswer, type TextFilePart, type ToolSet } from "./interface/tools";
import { type AgentChange, type LastChanges, lastChanger } from "./lastChanges";
import type { AutoAssignState, Failure } from "./record";
import { reviewToSend } from "./reviewChoice";
import { threadsWithWorkIn } from "./threadCounts";
import {
  DONE_RULE,
  askMessage,
  askText,
  assignmentPrompt,
  coveredText,
  type HeldThread,
  type OpenScope,
  registerAskProblem,
  reviewAskProblem,
  reviewProposes,
  reviewProposesAny,
  scopeName,
  stagesToUpdateAfter,
  threadAsks,
} from "./waiting";

/** Whom a thread is assigned to as the spec owner sends a message in it or asks for a register: an agent, or a new internal agent started from a template. */
export type AssignTarget = { agent: AgentId } | { template: string };

/** How long a request to an internal agent's AI provider may go without anything returned before the agent fails the thread. */
const INTERNAL_REQUEST_TIMEOUT_MS = 5 * 60_000;

/** What Delegation serves a project host's clients; the project protocol's host API extends it. */
export interface DelegationHostApi {
  /** Assign a thread waiting for an agent that no agent has; refused while what it concerns is not in `confirmed`. */
  assignThread(key: string, target: AssignTarget, confirmed?: string[]): void;
  /** Stop the agents working on these waiting threads. */
  stopAgents(keys: string[]): void;
  /** Ask the agent that has a waiting thread to continue its work on it. */
  continueThread(key: string): void;
  /** Withdraw a waiting thread no agent has from waiting. */
  withdrawThread(key: string): void;
  /** Cancel the Review request an open thread asks for a review from, by its message; ending the assignment of the agent that has the thread is refused while that is not in `confirmed`. */
  cancelReviewRequest(scopeId: string, threadId: string, messageId: string, confirmed?: string[]): void;
  /** Give the Review request an open thread asks for a review from, by its message, to an agent while no agent has it, with no new message: the thread waits for an agent, if it did not, and that agent has it; refused while what it concerns is not in `confirmed`. */
  assignReviewRequest(scopeId: string, threadId: string, messageId: string, target: AssignTarget, confirmed?: string[]): void;
  /** Ask for registers of a module to be updated, each in a thread of its own: the first assigned to `target` or to none, every other to none. */
  askToUpdate(scopeId: string, registers: string[], target: AssignTarget | null, confirmed?: string[]): void;
  /** Send a Review request: in a thread of its own on a register for `threadId` null, else in the thread; of what changed since it was last reviewed, or of everything; with the spec owner's own message, if any; assigned to `target` or to none. */
  requestReview(request: ReviewRequest, target: AssignTarget | null, confirmed?: string[]): void;
  /** Ask an agent to unpark a parked thread, assigned to `target` or to none. */
  askToUnpark(scopeId: string, threadId: string, target: AssignTarget | null, confirmed?: string[]): void;
  /** Set or clear the agent of a module. */
  setScopeAgent(scopeId: string, agentId: AgentId | null): void;
  /** Take an agent off a thread's list of workers, by the thread's key; taking off the agent the thread is assigned to ends that assignment, refused while that is not in `confirmed`. */
  removeWorker(key: string, agentId: AgentId, confirmed?: string[]): void;
  /** Turn auto-assign on or off for an open thread; turned on, it stops at a choice until `setSendsChoices` has it send them. */
  setAutoAssign(scopeId: string, threadId: string, on: boolean): void;
  /** Have auto-assign, on in an open thread, send choices too, or stop at one. */
  setSendsChoices(scopeId: string, threadId: string, on: boolean): void;
  /** The spec owner answered the question they were asked about a move in the history, or gave it up, by its id; nothing for one that is not open. */
  moveQuestionEnded(question: string): void;
}

/**
 * What the page sends with a move in the history: the thread whose cascade
 * the spec owner goes through, null for none; and, once they were asked to
 * confirm the move, the keys of what they confirmed and the move as they were
 * asked about it.
 */
export interface MoveRequest {
  goneThrough: ThreadPlace | null;
  confirmed?: string[];
  asked?: AskedMove;
}

/** A Review request as the spec owner sends it. */
export interface ReviewRequest {
  scopeId: string;
  register: string;
  /** The thread it is sent in; null to open a thread of its own on the register. */
  threadId: string | null;
  /** What changed since it was last reviewed, or everything. */
  of: "what changed" | "everything";
  /** In a thread whose changes hold a unit: the module or the product level, and its registers, whose held units it covers; null in any other thread. */
  covers: { scopeId: string; registers: string[] } | null;
  /** The spec owner's own message with it; empty for none. */
  text: string;
}

/** What the spec owner may ask of a register now: its update, its review, and in one step the update of the stages building on it. */
export interface RegisterAsks {
  scopeId: string;
  register: string;
  update: boolean;
  review: boolean;
  updateAfter: string[];
}

/** A waiting thread as the page sees it, with why its agent cannot be asked to continue, if it cannot. */
export type WaitingView = WaitingThreadState & { continueProblem: string | null };

/** The agents a thread is sent to first: for a message, and for a Review request; null where none comes first. */
export interface ThreadDefaults {
  send: AgentId | null;
  review: AgentId | null;
}

/** What the page shows of Delegation. */
export interface DelegationView {
  waiting: WaitingView[];
  /** Each wait the spec owner withdrew, by the message that set it waiting. */
  withdrawn: { scopeId: string; threadId: string; messageId: string; at: string | null }[];
  /** Each Review request the spec owner cancelled, by its message. */
  cancelledReviews: { scopeId: string; threadId: string; messageId: string; at: string | null }[];
  /** The Review request each open thread asks for a review from, by thread key: the spec owner may cancel it. */
  openReviewRequests: Record<string, string>;
  /** The agents the open Review request of each thread asks to review their own work, should it go to them, by thread key. */
  reviewRequestOwnWork: Record<string, AgentId[]>;
  asks: RegisterAsks[];
  scopeAgents: Record<string, AgentId>;
  /** By thread key. */
  failures: Record<string, Failure>;
  /** The agents each thread was assigned to, oldest first, by thread key. */
  threadAgents: Record<string, AgentId[]>;
  startedIn: Record<AgentId, ThreadPlace>;
  /** The agents each open thread is sent to first, by thread key; the agent of its module comes after them. */
  defaults: Record<string, ThreadDefaults>;
  /** The latest change agents made to each item and to an item of each register, which a thread opened on it goes to first. */
  lastChanges: LastChanges;
  /** What a Review request in each open thread may cover, for a thread with anything to review, by thread key. */
  threadReviews: Record<string, ThreadReviewView>;
  /** The agents a Review request from each register, in a thread it opens, would ask to review their own work, by `scopeId/register`. */
  registerOwnWork: Record<string, AgentId[]>;
  /** Each open thread's list of workers, by thread key. */
  workers: Record<string, AgentId[]>;
  /** The thread each agent works on: the open thread that is not parked whose list of workers holds it. */
  workingOn: Record<AgentId, NamedThread>;
  /** Auto-assign, by thread key, in each thread where it is on or turned itself off; it is off in every other. */
  autoAssign: Record<string, AutoAssignState>;
  /** The messages auto-assign sent, by id. */
  sentByAutoAssign: string[];
}

export const EMPTY_DELEGATION_VIEW: DelegationView = {
  waiting: [],
  withdrawn: [],
  cancelledReviews: [],
  openReviewRequests: {},
  reviewRequestOwnWork: {},
  asks: [],
  scopeAgents: {},
  failures: {},
  threadAgents: {},
  startedIn: {},
  defaults: {},
  lastChanges: { items: {}, registers: {} },
  threadReviews: {},
  registerOwnWork: {},
  workers: {},
  workingOn: {},
  autoAssign: {},
  sentByAutoAssign: [],
};

/** A part of what a Review request in a thread may cover, as the page shows it: how many units it holds, how many changed, the agents whose findings and choices are open there, the latest first, and the agents a review of it would ask to review their own work. */
export interface ReviewPartView {
  scopeId: string;
  register: string;
  units: number;
  changed: number;
  givers: AgentId[];
  ownWork: AgentId[];
}

/** What a Review request in a thread may cover, as the page shows it. */
export interface ThreadReviewView {
  /** Whether the thread has a Review answer, so that a review of only what changed can be asked for. */
  answered: boolean;
  /** Whether the thread's changes hold a unit, so that the spec owner chooses what the request covers. */
  held: boolean;
  parts: ReviewPartView[];
}

/** What a host sends its clients of Delegation. */
export type DelegationHostEvent = { type: "delegation"; view: DelegationView };

/** Messages in the spec owner's name ready to send, each asking something of an agent: in one thread, or each opening one on its register. */
interface ReadyAsks {
  scopeId: string;
  /** The thread they are sent in; null for each to open one. */
  threadId: string | null;
  /** What each asks. */
  ask: Ask;
  messages: readonly { register: string; text: string }[];
  /** The agent the first message's thread is assigned to, as an agent works on one thread at a time; null for none. The thread of every other message waits with no agent. */
  target: AssignTarget | null;
  /** How the history describes the step they make, where it does so by more than its kind. */
  description?: string;
}

/** The names of a store's methods, its actions among them. */
type StoreMethodName = { [Name in keyof Store]-?: Store[Name] extends (...args: never[]) => unknown ? Name : never }[keyof Store];

/** An action of the spec owner's that a store takes, the one of the module or the product level `scopeId` names, with its arguments and the kind of change its step names. */
export interface StoreAction {
  store: Store;
  scopeId: string;
  name: StoreMethodName;
  args: readonly unknown[];
  kind: ChangeKind;
}

/** A target that names no agent yet: a new internal agent, which no thread has. */
const NEW_AGENT = "a new internal agent";

/** The instructions every agent gets of the work on the spec. */
function workInstructions(): string {
  return `Requireganizer holds the spec the spec owner signs for this project, register by register, each item traced to what it builds on. Read it before building: get_workflow_state, called with no scope, lists the modules and the product level, each by the id to pass as scope to each tool that takes one, and, given a scope, shows which registers there are and which stages are open; get_register_rules gives the published rules of each kind of item a register holds, and get_items reads a register's items. ${FINGERPRINT_RULE} Write, change and remove items with write_items, always for a thread assigned to you; the spec owner signs them, and no tool signs. The changes made for a thread are its cascade: while a change is not signed, the cascade holds the item it adds, changes or removes, every item resting on it, and the coverages and impacts on them; signing a change releases them, but for each item it put out of date and each coverage and impact it left without a signature that counts, which the cascade holds until that one is signed itself. A write that would change, put out of date or build on what another thread's cascade holds is refused and changes nothing; ask the spec owner, or ask for that thread to be parked with request_parking, then write again once it is parked. You work on one thread at a time: each thread keeps a list of its workers, the agent that opened it and each agent assigned to it for work, any ask but a review, until the spec owner takes the agent off it or resolves the thread; while you are on the list of an open thread that is not parked, an assignment of another thread to you for work is refused, naming that thread. Ask the spec owner to take you off a thread's workers to work elsewhere. Your writes of items for a thread assigned to you for a review are refused, since a Review answer gives no changes; your writes for another thread assigned to you go on as usual. The spec owner assigns you threads by your name; a message telling you of one names it by its thread_id and gives the id of its assignment, which you pass to report_cannot_answer, its register, what it asks (kind: message, an answer to the spec owner's message; update, the update of the register; review, a review; unpark, unparking the thread), and its scope, the id of the module or of the product level it is in, with a module's name as scope_name: pass that scope to each tool that takes one. A tool that names a thread works on that thread's module or product level and takes no scope. Read the thread with get_thread, and see each image its messages name with get_images and read each text file they name with get_text_file. Answer a thread with a reply in it, with reply_to_thread, or with write_items and its reply; your reply to a thread assigned to you may give findings, each naming an item, a published rule of its kind that it breaks, and how. Your reply to a thread assigned to you for work, never for a review, gives done, the registers it marks done. ${DONE_RULE} An agent that cannot answer marks none. Your reply ends your assignment to the thread. When you cannot answer a thread assigned to you, pass the id of its assignment to report_cannot_answer. To point the spec owner to a set of items, coverages and impacts that need them, pass pointTo with write_items or reply_to_thread, with one text of at most 80 characters saying why. For work the spec owner asks of you outside the project, bring it into the thread you work on with continue_thread, or open a thread with open_thread first while you work on none. ${replyRulesText()}`;
}

/** A store action by the spec owner as the threads agents have may concern it. */
function storeAction(store: Store, scopeId: string, name: string, args: readonly unknown[], to: AgentId | null): SpecOwnerAction {
  const place = messagePlace(store, name, args);
  if (place != null) return { kind: "send message", scopeId, ...place, to, ask: null };
  return name === "resolveThread" && typeof args[0] === "string" ? { kind: "resolve thread", scopeId, threadId: args[0] } : { kind: "change the project" };
}

/** The register a store action of the spec owner's that sends a message sends it in, and its thread, null for one it opens; null for any other action. */
function messagePlace(store: Store, name: string, args: readonly unknown[]): { register: string; threadId: string | null } | null {
  switch (name) {
    case "replyAsSpecOwner": {
      const thread = typeof args[0] === "string" ? store.threads.find(({ id }) => id === args[0]) : undefined;
      return thread == null ? null : { register: thread.register, threadId: thread.id };
    }
    case "messageUnit": {
      const register = typeof args[0] === "string" ? store.unitState(args[0])?.register : undefined;
      return register == null ? null : { register, threadId: store.openThreadOf(args[0] as string)?.id ?? null };
    }
    case "openRegisterThread":
      return typeof args[0] === "string" ? { register: args[0], threadId: null } : null;
    default:
      return null;
  }
}

/** The agent a target names, or the stand-in for a new internal agent. */
const targetAgent = (target: AssignTarget): AgentId => ("agent" in target ? target.agent : NEW_AGENT);

/**
 * Delegation as a project host holds it: the threads waiting for an agent
 * and the agents that have them, the work agents do on the spec through the
 * agent interface, the notices agents get of their threads, and the gates
 * every action by the spec owner that concerns those threads goes
 * through.
 */
export class DelegationHost {
  readonly desk: Desk;
  readonly api: DelegationHostApi;
  private sentView = "";
  private viewScheduled = false;
  /** The session's name for what it kept beside the project when Delegation last took its record from it. */
  private loadedId: string | null = null;

  constructor(
    private readonly session: ProjectSession,
    private readonly agents: AgentsHost,
    /** Each thread's cascade, which agents' work on the spec goes into. */
    private readonly cascades: CascadesHost,
    /** Send the view to every client. */
    private readonly broadcast: (view: DelegationView) => void,
    /** What other modules give agents through the agent interface. */
    private readonly additions: readonly AgentInterfaceAddition[] = [],
  ) {
    this.desk = new Desk(
      () => {
        const snapshot = session.getSnapshot();
        return snapshot.status === "ready" ? snapshot.store : null;
      },
      (record) => session.keepBeside("delegation", record),
      cascades,
    );
    const { desk } = this;
    desk.subscribe(() => this.scheduleView());
    cascades.desk.subscribe(() => this.scheduleView());
    agents.registry.subscribe(() => this.scheduleView());
    agents.runner.subscribe(() => this.scheduleView());
    agents.provideWork({
      tools: () => agentToolDescriptions(this.toolSet()),
      call: async (name, args, agent) => {
        this.requireOpenProject();
        const work = this.work(agent);
        const makes = agentToolChange(name, work);
        const run = () => callAgentTool(name, args, work, agent);
        const answer = makes == null ? session.read(run) : session.change(makes, run, { agentId: agent.id });
        if (typeof answer === "string") return { text: answer, images: [] };
        if ("textFile" in answer) return { text: await this.textFilePart(answer.textFile, agent), images: [] };
        return { text: answer.text, images: await this.shownImages(answer.images) };
      },
      instructions: workInstructions,
    });
    // Archiving an agent that has threads is confirmed; once archived, its assignments end and no module has it as its agent.
    agents.guardArchiving((agentId, confirmed, asks) => void desk.check({ kind: "archive", agentId, asks }, confirmed, this.labelOf));
    agents.registry.onArchived((agentId) => {
      for (const held of desk.held()) {
        if (held.holder.agentId !== agentId) continue;
        agents.runner.abort(agentId, threadKey({ scopeId: held.scopeId, threadId: held.thread.id }));
        desk.endAssignment(held.holder.assignmentId, "archived");
      }
      desk.clearScopeAgent(agentId);
    });
    // A coding agent let in hears of each thread it has.
    agents.registry.onLetIn((agentId) => {
      for (const held of desk.held()) if (held.holder.agentId === agentId) this.tell(held, "let in");
    });
    // The agent that has a thread hears of each message another agent adds to it.
    desk.onAgentMessage((place, by) => {
      const held = desk.waitingIn(place.scopeId, place.threadId);
      if (held?.holder != null && held.holder.agentId !== by) this.tell(held as HeldThread, "message", by);
    });
    // Auto-assign goes on from a reply once it is made and kept as a step of its own.
    desk.onAnswered((place) => queueMicrotask(() => this.autoAssign(place)));
    // Parking or unparking a thread an agent has, or one that leaves such a thread frozen, is confirmed, and stops the agent.
    cascades.guardThreads((places, frozen, confirmed) => this.clearAction({ kind: "park or unpark", threads: places }, confirmed, frozen));
    // Unparking a thread makes its list of workers count again, refused while that would put an agent on two such lists.
    cascades.guardUnparking((place) => {
      const problems = desk.workersOf(place).flatMap((agentId) => {
        const elsewhere = desk.worksElsewhere(agentId, place);
        return elsewhere == null ? [] : [unitText`“${this.labelOf(agentId)}”, one of its workers, works on “${cascades.desk.namedThreadLabel(elsewhere)}” (thread ${elsewhere.threadId}).`];
      });
      if (problems.length > 0) throw new UserFacingError(unitText`The thread cannot be unparked while an agent on its workers works on another thread, as an agent works on one thread at a time: ${joinedUnitText(problems, " ")} The spec owner can take it off one of the two threads' workers first.`);
    });
    // The agent that asked for threads to be parked hears how the spec owner decided, an act in the thread it asked in that no check of a `SpecOwnerAction` sees.
    cascades.onParkRequestDecided((place, request) => {
      desk.attended(place);
      this.tellDecided(place, request);
    });
    this.api = {
      assignThread: (key, target, confirmed = []) => this.assignWaiting(key, target, confirmed),
      stopAgents: (keys) => this.stop(desk.held().filter(({ key }) => keys.includes(key))),
      continueThread: (key) => {
        const waiting = desk.waitingThread(key);
        if (waiting.holder == null) throw new UserFacingError("No agent has that thread.");
        const problem = this.continueProblem(waiting as HeldThread);
        if (problem != null) throw new UserFacingError(problem);
        this.tell(waiting as HeldThread, "continue");
      },
      withdrawThread: (key) => desk.withdraw(key),
      cancelReviewRequest: (scopeId, threadId, messageId, confirmed = []) => {
        const place = { scopeId, threadId };
        if (desk.openReviewRequest(place) !== messageId) throw new UserFacingError("That is not a Review request the thread still asks for a review from.");
        this.stop(desk.check({ kind: "cancel review request", place }, confirmed, this.labelOf));
        desk.cancelReview(place, messageId);
      },
      assignReviewRequest: (scopeId, threadId, messageId, target, confirmed = []) => {
        const place = { scopeId, threadId };
        if (desk.openReviewRequest(place) !== messageId) throw new UserFacingError("That is not a Review request the thread still asks for a review from.");
        const waiting = desk.waitingIn(scopeId, threadId);
        if (waiting != null) {
          this.assignWaiting(waiting.key, target, confirmed);
          return;
        }
        // The thread no longer waits for an agent, as after an undo of the Review answer that ended its wait: it waits anew on the request itself, which no message adds to.
        this.requireTarget(target, scopeId, desk.threadAt(place)!.register, place, false, false);
        this.stop(desk.check({ kind: "assign review request", place, agentId: targetAgent(target) }, confirmed, this.labelOf));
        this.assign(desk.setWaiting(scopeId, threadId, messageId).id, target);
      },
      askToUpdate: (scopeId, registers, target, confirmed = []) => this.askToUpdate(scopeId, registers, target, confirmed),
      requestReview: (request, target, confirmed = []) => this.sendAsks(this.readyReview(request, target), confirmed),
      askToUnpark: (scopeId, threadId, target, confirmed = []) => this.askToUnpark({ scopeId, threadId }, target, confirmed),
      setScopeAgent: (scopeId, agentId) => {
        desk.scope(scopeId);
        if (agentId != null) {
          const agent = agents.registry.agent(agentId);
          if (agent == null || agent.name == null || agent.archived) throw new UserFacingError("Only an agent that has a name and is not archived can be the agent of a module or the product level.");
        }
        desk.setScopeAgent(scopeId, agentId);
      },
      removeWorker: (key, agentId, confirmed = []) => {
        const place = parseThreadKey(key);
        if (!desk.workersOf(place).includes(agentId)) throw new UserFacingError("That agent is not one of the thread's workers.");
        this.stop(desk.check({ kind: "remove worker", place, agentId }, confirmed, this.labelOf));
        desk.removeWorker(place, agentId);
      },
      setAutoAssign: (scopeId, threadId, on) => desk.setAutoAssign({ scopeId, threadId }, on ? { onSince: new Date().toISOString(), sendsChoices: false } : null),
      setSendsChoices: (scopeId, threadId, on) => desk.setSendsChoices({ scopeId, threadId }, on),
      moveQuestionEnded: (question) => session.moveQuestionEnded(question),
    };
  }

  /** An agent as the spec owner reads it. */
  private readonly labelOf = (agentId: AgentId): string => this.agents.registry.label(agentId);

  /**
   * What decides whether an agent can take a thread of a register, the
   * thread or one it opens, apart from the agent: a parked thread is taken
   * only to be unparked, while it asks for that or `unparking` is about to
   * ask it; a frozen thread is taken by none; taken for work, `forWork`, by
   * an agent working on no other thread.
   */
  private takeContext(scopeId: string, register: string, thread: ThreadPlace | null, unparking = false, forWork = true): TakeContext {
    const { store } = this.desk.scope(scopeId);
    const parked = thread != null && !unparking && this.cascades.isParked(thread);
    const frozen = thread == null ? null : this.cascades.frozen(thread);
    return {
      thread,
      closed: parked ? "The thread is parked: it takes nothing but a request to unpark it." : (frozen ?? store.threadClosed(thread?.threadId ?? null, register, thread == null ? "new threads" : "assignment")),
      startedIn: this.desk.kept.startedIn,
      forWork,
      workingOn: this.workingOn(),
    };
  }

  /** The thread each agent works on, named. */
  private workingOn(): Record<AgentId, NamedThread> {
    const working: Record<AgentId, NamedThread> = {};
    for (const agentId of new Set(Object.values(this.desk.kept.workers).flat())) {
      const place = this.desk.workingOn(agentId);
      if (place != null) working[agentId] = { ...place, label: this.cascades.desk.threadLabel(place) };
    }
    return working;
  }

  /** Refuse a target that cannot take a thread of the register, `unparking` it for a parked thread, for work unless `forWork` is false: an agent, or a new internal agent, whose template must still be there. */
  private requireTarget(target: AssignTarget, scopeId: string, register: string, thread: ThreadPlace | null, unparking = false, forWork = true): void {
    if ("template" in target) {
      if (!this.agents.registry.templates.read().some(({ id }) => id === target.template)) throw new UserFacingError("That template was removed.");
      const { closed } = this.takeContext(scopeId, register, thread, unparking, forWork);
      if (closed != null) throw new UserFacingError(closed);
      return;
    }
    const agent = this.agents.registry.agent(target.agent);
    if (agent == null) throw new UserFacingError("That agent is no longer there.");
    const why = whyCannotTake(agent, this.takeContext(scopeId, register, thread, unparking, forWork));
    if (why != null) throw new UserFacingError(unitText`“${this.labelOf(agent.id)}” cannot take this thread. ${why}`);
  }

  /** Hand a waiting thread no agent has to a target, starting a new internal agent for one that names a template, and tell the agent. */
  /** Assign a thread waiting for an agent that no agent has: refused while the target cannot take it, or while what it concerns is not in `confirmed`. */
  private assignWaiting(key: string, target: AssignTarget, confirmed: readonly string[]): void {
    const waiting = this.desk.waitingThread(key);
    if (waiting.holder != null) throw new UserFacingError(`“${this.labelOf(waiting.holder.agentId)}” has that thread. Stop it first.`);
    this.requireTarget(target, waiting.scopeId, waiting.register, { scopeId: waiting.scopeId, threadId: waiting.thread.id }, waiting.ask.kind === "unpark", waiting.ask.kind !== "review");
    this.stop(this.desk.check({ kind: "assign", key, agentId: targetAgent(target) }, confirmed, this.labelOf));
    this.assign(key, target);
  }

  private assign(key: string, target: AssignTarget): void {
    const waiting = this.desk.waitingThread(key);
    const place = { scopeId: waiting.scopeId, threadId: waiting.thread.id };
    let agentId: AgentId;
    if ("template" in target) {
      agentId = this.agents.registry.startInternal(target.template, null);
      this.desk.startedIn(agentId, place);
    } else {
      agentId = target.agent;
    }
    this.desk.assign(key, agentId);
    this.tell(this.desk.waitingThread(key) as HeldThread, "assigned");
  }

  /** Stop the agents working on these threads: their assignments end, and each is told. */
  private stop(threads: readonly HeldThread[]): void {
    for (const held of threads) this.stopping(held)(true);
  }

  /** Stops the agent that has a thread working on it, once called, whatever the project shows by then: an internal agent's run ends, and a coding agent is told; its assignment ends too when `ends`. */
  private stopping(held: HeldThread): (ends: boolean) => void {
    const { agentId, assignmentId } = held.holder;
    const notice = {
      content: `The spec owner stopped you working on a thread: ${this.desk.summary(held)}. Your answer to it no longer counts; leave it.`,
      meta: this.noticeMeta(held, { stopped: "true" }),
    };
    return (ends) => {
      if (ends) this.desk.endAssignment(assignmentId, "stopped");
      if (this.agents.registry.agent(agentId)?.kind === "internal") this.agents.runner.abort(agentId, threadKey({ scopeId: held.scopeId, threadId: held.thread.id }));
      else this.agents.registry.tell(agentId, notice);
    };
  }

  /** What a notice of a thread gives besides its text: the assignment's id, the thread, its register, what it asks, and its scope, a module's with its name. */
  private noticeMeta(held: HeldThread, extra: Record<string, string> = {}): Record<string, string> {
    const { id, name } = scopeName(this.desk.scope(held.scopeId));
    return { id: held.holder.assignmentId, thread_id: held.thread.id, register: held.register, kind: held.ask.kind, scope: id, ...(name == null ? {} : { scope_name: name }), ...extra };
  }

  /**
   * Tell the agent that has a thread of it: that the thread was assigned to
   * it, that the spec owner asks it to continue, that another agent or the
   * spec owner added a message, or, once let in, that it has it. An internal
   * agent runs on it, or hears of it while it runs on it; a coding agent is
   * told only while its coding tool takes messages into its session and it
   * is let in.
   */
  private tell(held: HeldThread, why: "assigned" | "continue" | "message" | "let in", by: AgentId | null = null): void {
    const summary = this.desk.summary(held);
    const prompt = assignmentPrompt(held, summary, this.desk.scope(held.scopeId), this.desk.scopes());
    const said: Record<typeof why, string> = {
      assigned: prompt,
      continue: `The spec owner asks you to continue your work on a thread assigned to you: ${summary}. ${prompt}`,
      message: `${by == null ? "The spec owner" : `“${this.labelOf(by)}”`} added a message to a thread assigned to you: ${summary}. Read it with get_thread before you go on.`,
      "let in": `You have a thread assigned to you: ${summary}. ${prompt}`,
    };
    this.notify(held, said[why]);
  }

  /** Give the agent that has a thread a notice of it: an internal agent runs on it, or hears of it while it runs; a coding agent let in is told while its coding tool takes messages into its session. */
  private notify(held: HeldThread, text: string): void {
    const agent = this.agents.registry.agent(held.holder.agentId);
    if (agent == null || agent.archived) return;
    if (agent.kind === "internal") {
      this.runInternal(held, agent, text);
      return;
    }
    if (!agent.letIn) return;
    if (this.agents.registry.tell(agent.id, { content: text, meta: this.noticeMeta(held) })) this.desk.noteNotified(held.holder.assignmentId);
  }

  /** Tell the agent that asked, in a thread it has, for threads to be parked how the spec owner decided. */
  private tellDecided(place: ThreadPlace, request: ParkRequest): void {
    const held = this.desk.waitingIn(place.scopeId, place.threadId);
    if (held?.holder == null || held.holder.agentId !== request.agentId) return;
    const named = (threads: readonly ThreadPlace[]) => threads.map((asked) => `“${this.cascades.desk.threadLabel(asked)}” (thread ${asked.threadId})`).join(", ");
    const parked = request.threads.filter((asked) => this.cascades.isParked(asked));
    const unparked = request.threads.filter((asked) => !this.cascades.isParked(asked));
    const ownParked = this.cascades.isParked(place);
    const goOn = ownParked ? "If you cannot unpark it otherwise, call report_cannot_answer." : `Ask the spec owner in thread ${place.threadId} how to go on.`;
    this.notify(
      held as HeldThread,
      request.decided?.how === "approved"
        ? [
            ...(parked.length === 0 ? [] : [`The spec owner approved your request and parked ${named(parked)}.`]),
            ...(unparked.length === 0 ? [] : [`${named(unparked)} could not be parked.`]),
            parked.length === 0 ? goOn : `Send your change again for thread ${place.threadId}.`,
          ].join(" ")
        : `The spec owner declined your request to park ${named(request.threads)}. ${goOn}`,
    );
  }

  /** The images at the addresses a tool answers with; refused, naming each, when the project does not keep one. */
  private async shownImages(addresses: readonly string[]): Promise<ShownImage[]> {
    const read = await Promise.all(
      addresses.map(async (address) => {
        const bytes = await this.session.file(address);
        const mimeType = bytes == null ? null : imageTypeOf(bytes);
        return { address, image: bytes == null || mimeType == null ? null : { mimeType, data: base64Of(bytes) } };
      }),
    );
    const missing = read.filter(({ image }) => image == null).map(({ address }) => address);
    if (missing.length > 0) throw new UserFacingError(`The project keeps no image ${missing.join(" and no image ")}. Pass the address a message gives after image:, and leave out an image that is no longer kept.`);
    return read.map(({ image }) => image!);
  }

  /** The part of a text file a tool answers with, and for a coding agent, which can download it, a link to the whole; refused when the project does not keep it. */
  private async textFilePart(part: TextFilePart, agent: CallingAgent): Promise<string> {
    const { address } = part;
    const bytes = await this.session.file(address);
    const text = bytes == null || imageTypeOf(bytes) != null ? null : textOf(bytes);
    if (text == null) throw new UserFacingError(`The project keeps no text file ${address}. Pass the address a message gives after textfile:.`);
    return textFileAnswer(text, part, agent.kind === "coding" ? await this.session.fileLink(address) : null);
  }

  /** Have an internal agent work on a thread it has: told while it runs on it, else run on it; a run its AI provider fails ends its assignment, with why. */
  private runInternal(held: HeldThread, agent: AgentView, prompt: string): void {
    const topic = threadKey({ scopeId: held.scopeId, threadId: held.thread.id });
    const { runner } = this.agents;
    if (runner.steer(agent.id, topic, prompt) || runner.busyWith(agent.id, topic)) return;
    const { assignmentId } = held.holder;
    void runner
      .run(agent.id, {
        topic: { key: topic, label: this.desk.summary(held) },
        instructions: workInstructions(),
        prompt,
        tools: this.agents.internalTools(),
        call: (name, args, stopped) => this.agents.callTool(name, args, { internalAgent: agent.id, stopped }),
        requestTimeoutMs: INTERNAL_REQUEST_TIMEOUT_MS,
      })
      .then((outcome) => {
        if (outcome.kind === "failed") this.desk.endAssignment(assignmentId, "failed", outcome.why);
      });
  }

  /** Why the agent that has a thread cannot be asked to continue its work on it now; null when it can. */
  private continueProblem(held: HeldThread): string | null {
    const agent = this.agents.registry.agent(held.holder.agentId);
    if (agent == null) return "Its agent is gone.";
    if (agent.kind === "internal") {
      return this.agents.runner.busyWith(agent.id, threadKey({ scopeId: held.scopeId, threadId: held.thread.id })) ? "It is running on the thread now." : null;
    }
    if (!agent.connected) return "It is not connected.";
    if (!agent.reachable) return "Its coding tool takes no message into its session.";
    if (!agent.letIn) return "You have not let it in since it last connected.";
    if (this.desk.readSinceNotified(held.holder.assignmentId)) return "It read the thread since it was last told of it, so it is working on it.";
    return null;
  }

  /**
   * The threads whose agents an action by the spec owner that changes the
   * project stops. Refused while the project takes no change, and while the
   * action concerns what `confirmed` does not name, the threads it would leave
   * frozen, given by id, included.
   */
  private cleared(action: SpecOwnerAction, confirmed: readonly string[], frozen?: ReadonlySet<string>): HeldThread[] {
    this.session.requireChangeable();
    return this.desk.check(action, confirmed, this.labelOf, frozen);
  }

  /** Stop the agents an action by the spec owner that changes the project concerns, once nothing `cleared` checks refuses it. */
  private clearAction(action: SpecOwnerAction, confirmed: readonly string[], frozen?: ReadonlySet<string>): void {
    this.stop(this.cleared(action, confirmed, frozen));
  }

  /**
   * Send what the spec owner asks of an agent, refused while what it concerns
   * is not in `confirmed`. The messages are tried first, so what refuses one,
   * such as a wrong mention, is found before any agent is stopped.
   */
  private sendAsks({ scopeId, threadId, ask, messages, target, description }: ReadyAsks, confirmed: readonly string[]): void {
    const { store } = this.desk.scope(scopeId);
    const annotations = asksAnnotation(ask);
    const send = ({ register, text }: (typeof messages)[number]): string => {
      if (threadId == null) return store.openRegisterThread(register, text, annotations);
      store.replyAsSpecOwner(threadId, text, annotations);
      return threadId;
    };
    this.session.getSnapshot().store.tried(() => messages.forEach(send), () => null);
    const addressed = messages.map((message, index) => ({ message, target: index === 0 ? target : null }));
    this.stop(addressed.flatMap(({ message: { register }, target: each }) => this.cleared({ kind: "send message", scopeId, register, threadId, to: each == null ? null : targetAgent(each), ask }, confirmed)));
    this.session.change("thread message", () => addressed.forEach(({ message, target: each }) => this.setWaiting(scopeId, send(message), each)), "spec owner", undefined, description);
  }

  /**
   * The spec owner's message, the last of a thread, set it waiting: what
   * waited in the thread before ends. The agent that has the thread, sent
   * the message, keeps it and is told; else the thread is assigned to the
   * target, if any.
   */
  private setWaiting(scopeId: string, threadId: string, target: AssignTarget | null): void {
    const { store } = this.desk.scope(scopeId);
    const message = store.threads.find(({ id }) => id === threadId)?.messages.at(-1);
    if (message == null) return;
    const wait = this.desk.setWaiting(scopeId, threadId, message.id);
    const waiting = this.desk.waitingThread(wait.id);
    if (waiting.holder != null) {
      this.tell(waiting as HeldThread, "message");
      return;
    }
    if (target != null) this.assign(wait.id, target);
  }

  /** Ask for registers to be updated, each in a thread of its own on the register: the first assigned to the target, or to none, every other to none. */
  private askToUpdate(scopeId: string, registers: readonly string[], target: AssignTarget | null, confirmed: readonly string[]): void {
    const asked = this.desk.scope(scopeId);
    const { store } = asked;
    if (registers.length === 0) throw new UserFacingError("Name a register to ask for.");
    for (const register of registers) {
      if (!store.workflow.isRegister(register)) throw new UserFacingError(`There is no register ${register}.`);
      const problem = registerAskProblem(asked, this.desk.kept, this.desk.reviewAnswersOf, register);
      if (problem != null) throw new UserFacingError(problem);
    }
    if (target != null) this.requireTarget(target, scopeId, registers[0]!, null);
    const ask: Ask = { kind: "update" };
    const labelOf = (register: string) => store.workflow.register(register).label;
    const messages = registers.map((register) => ({ register, text: askText(ask, labelOf(register), false, null) }));
    this.sendAsks({ scopeId, threadId: null, ask, messages, target, description: `Asked for the update of ${registers.map(labelOf).join(", ")}` }, confirmed);
  }

  /**
   * A Review request ready to send: in a thread of its own on a register, or
   * in an open thread that is not parked, of what changed since it was last
   * reviewed or of everything; with the spec owner's own message, if any,
   * after what it asks; assigned to the target, or to none. Refused when it
   * cannot be asked for, or when the target cannot take the thread.
   */
  private readyReview(request: ReviewRequest, target: AssignTarget | null): ReadyAsks {
    const { scopeId, register, threadId, of, text } = request;
    const asked = this.desk.scope(scopeId);
    const { store } = asked;
    if (!store.workflow.isRegister(register)) throw new UserFacingError(`There is no register ${register}.`);
    const place = threadId == null ? null : { scopeId, threadId };
    const thread = place == null ? null : this.desk.threadAt(place);
    if (place != null && (thread == null || thread.resolution != null)) throw new UserFacingError("That thread is no longer open.");
    if (place != null && this.cascades.isParked(place)) throw new UserFacingError("The thread is parked: it takes nothing but a request to unpark it.");
    const frozen = place == null ? null : this.cascades.frozen(place);
    if (frozen != null) throw new UserFacingError(frozen);
    if (place == null) {
      const problem = reviewAskProblem(asked, this.desk.kept, this.desk.reviewAnswersOf, register);
      if (problem != null) throw new UserFacingError(problem);
    }
    let covers: ReviewCovers | null = null;
    let units: string[] | null = null;
    if (place != null) {
      const { held, parts } = this.desk.reviewParts(place);
      if (parts.length === 0) {
        throw new UserFacingError(
          held ? "Nothing the thread's cascade holds is at its front: it all waits on what is not signed yet, so there is nothing to review now." : "The thread's changes hold nothing, and it is not on a register, so it has nothing to review.",
        );
      }
      if (held !== (request.covers != null)) throw new UserFacingError("What the thread's changes hold changed meanwhile; choose what to review again.");
      const chosen = request.covers == null ? parts : parts.filter((part) => part.scopeId === request.covers!.scopeId && request.covers!.registers.includes(part.register));
      if (chosen.length === 0 || (request.covers != null && chosen.length !== request.covers.registers.length)) throw new UserFacingError("The thread's changes hold nothing in what you chose; choose what to review again.");
      if (request.covers != null) covers = { scopeId: request.covers.scopeId, registers: chosen.map(({ register }) => register), units: chosen.flatMap((part) => part.units) };
      if (of === "what changed") {
        if (this.desk.reviewAnswersOf(place).size === 0) throw new UserFacingError("The thread has no Review answer yet, so ask for a review of everything.");
        units = chosen.flatMap(({ changed }) => changed);
        if (units.length === 0) throw new UserFacingError("Nothing in what you chose changed since it was last reviewed, and no finding or choice is open there.");
      }
    } else if (of === "what changed") {
      throw new UserFacingError("A thread of its own has no Review answer yet, so ask for a review of everything.");
    }
    if (target != null) this.requireTarget(target, scopeId, register, place, false, false);
    const coveredStore = covers == null ? store : this.desk.scope(covers.scopeId).store;
    const toSign = units == null ? null : units.filter((unitId) => !unitSigned(coveredStore, unitId)).length;
    const ask: Ask = { kind: "review", covers, units, toSign };
    const { label } = store.workflow.register(register);
    const proposes = covers == null ? reviewProposes(store, register) : reviewProposesAny(coveredStore, covers.registers);
    const message = askMessage(askText(ask, label, proposes, covers == null ? null : coveredText(this.desk.scopes(), covers)), text);
    return { scopeId, threadId, ask, messages: [{ register, text: message }], target, description: `Asked for a review of ${label}` };
  }

  /**
   * With auto-assign on in a thread, go on from the reply that ended an
   * agent's turn there: send what `nextAsk` gives, as the button of its rows
   * in the thread's cascade front does. Whatever stops that turns auto-assign
   * off there, with why, what the spec owner would confirm or be warned of
   * first included, as it confirms nothing for them. The agent that replied
   * hears of none of this.
   */
  private autoAssign(place: ThreadPlace): void {
    const state = this.desk.autoAssignIn(place);
    const thread = this.desk.threadAt(place);
    if (state == null || "offBecause" in state || thread == null) return;
    const { desk } = this.cascades;
    const { reviewAnswers } = desk.cascade(place);
    const { store: project } = this.session.getSnapshot();
    const named: NamedScopes = { scopes: namedScopes(project), scopeStore: project.openableScope };
    try {
      const next = nextAsk({ messages: thread.messages, front: frontRows(desk.work(place)), doneMarks: desk.standingDoneMarks(place), reviewAnswers, notes: desk.openNotes(place), onSince: state.onSince, sentByAutoAssign: this.desk.kept.sentByAutoAssign }, (at) => frontLabel(named, at));
      if (next == null) return;
      switch (next.ask) {
        case FrontAsk.Update: {
          const { text, decide } = updateRequest(named, desk.openNotes(place), next.rows, CHOICE_IF_KNOWN);
          if (decide && !state.sendsChoices) throw new UserFacingError("A choice is waiting for you. Make it and send it with “Address”, then turn auto-assign on again.");
          this.autoAddress(place, thread, text);
          break;
        }
        case FrontAsk.Review:
          this.autoReview(place, thread, { scopeId: next.rows[0]!.scopeId, registers: next.rows.map(({ register }) => register) });
          break;
      }
      this.desk.autoAssignSent(place);
    } catch (error) {
      if (!(error instanceof UserFacingError)) console.error("Auto-assign could not go on from an agent's reply.", error);
      this.desk.setAutoAssign(place, { offBecause: getUserFacingErrorMessage(error, "The next message could not be sent. Send it with “Address” or “Review”.") });
    }
  }

  /** Send in a thread the message "Address" writes into its message box, to the agent suggested for it. */
  private autoAddress({ scopeId, threadId }: ThreadPlace, { register }: Thread, text: string): void {
    const { store } = this.desk.scope(scopeId);
    const { suggested } = choicesFor(this.agents.registry.view(), this.view(), store, { scopeId, threadId, register });
    if (suggested == null) throw new UserFacingError("No agent is suggested to address what was found. Choose one with “Address”.");
    this.runStoreAction({ store, scopeId, name: "replyAsSpecOwner", args: [threadId, text], kind: "thread message" }, { agent: suggested.id }, []);
  }

  /** Send in a thread the Review request "Review" opens the thread's Review panel with for these registers, to the agent suggested for it. */
  private autoReview(place: ThreadPlace, { register }: Thread, chosen: NonNullable<ReviewRequest["covers"]>): void {
    const { of, covers, choices } = reviewToSend(this.agents.registry.view(), this.view(), this.desk.scope(place.scopeId).store, { ...place, register }, chosen);
    if (choices.suggested == null) throw new UserFacingError("No agent is suggested for the review. Choose one with “Review”.");
    const review = this.readyReview({ ...place, register, of, covers, text: "" }, { agent: choices.suggested.id });
    this.sendAsks(review, []);
  }

  /** Ask an agent to unpark a parked thread, assigned to the target, or to none. */
  private askToUnpark(place: ThreadPlace, target: AssignTarget | null, confirmed: readonly string[]): void {
    const { store } = this.desk.scope(place.scopeId);
    const thread = this.desk.threadAt(place);
    if (thread == null || !this.cascades.isParked(place)) throw new UserFacingError("That thread is not parked.");
    if (target != null) this.requireTarget(target, place.scopeId, thread.register, place, true);
    const ask: Ask = { kind: "unpark" };
    const text = askText(ask, store.workflow.register(thread.register).label, false, null);
    this.sendAsks({ ...place, ask, messages: [{ register: thread.register, text }], target, description: `Asked to unpark “${this.cascades.desk.threadLabel(place)}”` }, confirmed);
  }

  /**
   * Carry out a store action of the spec owner's as one step, whoever sends it
   * for them: refused while a cascade refuses it, while it would make the
   * Holds of cascades overlap, or as `clearStoreAction` refuses it, each
   * before any agent is stopped for it. A message it sends sets its thread
   * waiting, assigned to the target, if any. `movesFocusTo`, read once it ran,
   * is where it moves the spec owner's focus. Gives what the action gives.
   */
  runStoreAction({ store, scopeId, name, args, kind }: StoreAction, target: AssignTarget | null, confirmed: readonly string[], movesFocusTo?: () => FocusPlace | null): unknown {
    // The arguments come as the page sent them; the action refuses what it cannot take.
    const act = (): unknown => Reflect.apply(store[name], store, args);
    const before = this.cascades.clearStoreAction(store, name, args);
    const frozen = this.cascades.checkHeldApart(before, act);
    this.clearStoreAction(store, scopeId, name, args, confirmed, target, frozen);
    const result = this.session.change(kind, () => this.cascades.heldApart(before, act), "spec owner", movesFocusTo);
    this.cascades.storeActionDone(before);
    this.storeActionDone(store, scopeId, name, args, result, target);
    return result;
  }

  /**
   * Refuse a store action by the spec owner on `store`, the module or the
   * product level `scopeId` names, while it concerns threads agents have
   * that `confirmed` does not name, those of the threads it would leave
   * `frozen`, given by id, included, or while it would assign its thread to
   * an agent that cannot take it; stop the agents it concerns.
   */
  private clearStoreAction(store: Store, scopeId: string, name: string, args: readonly unknown[], confirmed: readonly string[], target: AssignTarget | null, frozen: ReadonlySet<string>): void {
    const place = messagePlace(store, name, args);
    if (place != null && target != null) {
      const holder = place.threadId == null ? null : this.desk.waitingIn(scopeId, place.threadId)?.holder;
      // The agent that has the thread keeps it; any other target must be able to take it, for work unless the thread still asks for a review.
      if (!("agent" in target) || holder?.agentId !== target.agent) {
        const thread = place.threadId == null ? null : { scopeId, threadId: place.threadId };
        const asked = thread == null ? null : store.threads.find(({ id }) => id === thread.threadId);
        const forWork = asked == null || threadAsks(asked, this.desk.reviewAnswersOf(thread!), this.desk.cancelledReviewsOf(thread!)).kind !== "review";
        this.requireTarget(target, scopeId, place.register, thread, false, forWork);
      }
    }
    this.clearAction(storeAction(store, scopeId, name, args, target == null ? null : targetAgent(target)), confirmed, frozen);
  }

  /**
   * Refuse archiving a module, or bringing an archived one back, while it
   * would make two cascades hold the same items, coverages or impacts, or
   * would leave a thread frozen that an agent has and `confirmed` does not
   * name; stop the agents of those it names. Bringing one back can
   * put an item that depends on an item of the module out of date, as that
   * item counts again; the cascade that changed that one then holds it, and
   * freezes the thread on it.
   */
  clearModuleChange(change: "archive" | "bring back", moduleId: string, confirmed: readonly string[] = []): void {
    if (change === "archive") this.checkArchivable(moduleId);
    const { store } = this.session.getSnapshot();
    const frozen = this.cascades.checkChangedProject(() => (change === "archive" ? store.archiveModule(moduleId, new Date().toISOString()) : store.bringBackModule(moduleId)));
    this.clearAction({ kind: "change the project" }, confirmed, frozen);
  }

  /**
   * Refuse archiving a module while an open thread is in it or has
   * unfinished work in it, wherever it was opened: each its card counts, and
   * each parked one that unparking would bring an item of it back for.
   */
  private checkArchivable(moduleId: string): void {
    const scopes = this.desk.scopes();
    const archived = scopes.find(({ id }) => id === moduleId);
    if (archived == null) return;
    const open = scopes.flatMap(({ id, store }) => store.threads.flatMap((thread) => (thread.resolution == null ? [{ scopeId: id, threadId: thread.id, thread }] : [])));
    const working = new Set(threadsWithWorkIn(moduleId, open, this.cascades.view().holds, (unitId) => archived.store.unitState(unitId) != null));
    const left = open.filter((each) => working.has(each) || this.cascades.parkedWithItemOf(each, moduleId));
    if (left.length === 0) return;
    const named = joinedUnitText(left.map((place) => unitText`“${this.cascades.desk.namedThreadLabel(place)}”`), ", ");
    throw new UserFacingError(unitText`“${archived.name ?? "The module"}” cannot be archived yet. ${left.length === 1 ? "This open thread is in it or has" : "These open threads are in it or have"} unfinished work in it: ${named}. Resolve ${left.length === 1 ? "it" : "them"} first.`);
  }

  /** A store action by the spec owner was carried out: their message set its thread waiting, assigned to the target, if any; a resolution ended its wait. */
  private storeActionDone(store: Store, scopeId: string, name: string, args: readonly unknown[], result: unknown, target: AssignTarget | null): void {
    if (name === "resolveThread" && typeof args[0] === "string") {
      this.desk.resolved(scopeId, args[0]);
      return;
    }
    const threadId = name === "replyAsSpecOwner" ? args[0] : name === "messageUnit" || name === "openRegisterThread" ? result : null;
    if (typeof threadId === "string" && store.threads.some(({ id }) => id === threadId)) this.setWaiting(scopeId, threadId, target);
  }

  /**
   * Check an action by the spec owner that shows another state of the
   * project: `move`, one in the history, or, for null, an import or opening
   * the project as it changed outside. Refused while it concerns what
   * `confirmed` does not name, threads agents have, those it would leave
   * frozen included, and each one across an import in place of the project;
   * and, for a move in the history, what changed since they were first asked
   * that it takes back too, asked again after each such change, and, while
   * they go through a cascade, what it changes outside it, which exits going
   * through it. Once the state is kept, the agents of the threads it concerns
   * are stopped, and the waits the record keeps stay as they are. An import in
   * place of the project, made, taken back or redone, leaves behind every
   * agent and thread the project has now: all work of agents stops, and which
   * agent has which thread stays with them for the way back. A move refused
   * until they confirm is given to `whenAsked`, as they are asked about it, in
   * the same turn, so no step comes between.
   */
  checkReplacing(move: HistoryAction | null, { confirmed = [], goneThrough = null, asked }: Partial<MoveRequest>, whenAsked: ((asked: AskedMove) => void) | null = null): StateCheck {
    return (after) => {
      const { session, cascades, desk } = this;
      const acrossImport = importKey(after) !== importKey(session.getSnapshot().store.state);
      const now = move == null ? null : session.askedMove(move);
      const since = move == null || asked == null ? null : session.changedSince(asked.from, after);
      const exits = move != null && goneThrough != null && cascades.canGoThrough(goneThrough);
      const shown = cascades.checkShowing(after, exits && !acrossImport ? { place: goneThrough, changes: session.changesTo(after) } : null);
      const stops = new Map(desk.held().map((held) => [held, this.stopping(held)]));
      let stopped: HeldThread[] = [];
      return {
        look: () => {
          // Undo, redo, going to a step and a restore point keep the Holds apart and each agent on one counting list of workers, as every other action does.
          const refused = move == null || acrossImport ? null : (shown.overlap() ?? this.sharedWorkers(after));
          if (refused != null) return refused;
          const frozen = acrossImport ? new Set<string>() : shown.frozen();
          stopped = desk.concernedByShowing([...stops.keys()], acrossImport, frozen);
          const asks: { key: string; text: () => UnitText }[] = [];
          if (since != null) {
            const state = cascades.desk.shownState(after, since.changes);
            const at = now!.asked.from;
            asks.push({ key: `changed since, up to ${at == null ? "no step" : `${at.kind} ${at.id}`}`, text: () => unitText`Since you were asked, ${this.authorsText(since.by)} changed ${cascades.desk.namedChanges(since.changes, state)}. If you go on, that is taken back too.` });
          }
          const outside = shown.outside();
          if (exits && (acrossImport || outside != null)) asks.push({ key: EXITS_GOING_THROUGH, text: () => this.exitsText(move, since == null ? now!.by : null, outside) });
          if ([...stopped, ...asks].every(({ key }) => confirmed.includes(key))) return null;
          return () => {
            const notes = asks.map(({ key, text }): ConfirmationNote => {
              const said = text();
              return { key, text: String(said), parts: said.parts };
            });
            const question = asked ?? now?.asked ?? null;
            if (question != null) whenAsked?.(question);
            return desk.confirmationNeeded(stopped, frozen, notes, question);
          };
        },
        kept: () => {
          for (const held of stopped) stops.get(held)!(!acrossImport);
          if (acrossImport) this.agents.runner.abortAll();
        },
      };
    };
  }

  /** What the spec owner is told of a move that exits going through a cascade: that it changes what is outside it, with who made the step when all it does is take that back or make it again; null for `outside` when it replaces the whole project. */
  private exitsText(move: HistoryAction, by: StepAuthor | null, outside: (() => UnitText) | null): UnitText {
    const exits = "If you go on, you exit going through.";
    if (outside == null) return unitText`It replaces the whole project. ${exits}`;
    const does = by == null ? "changes what is" : `${move.kind === "undo" ? "takes back" : "makes again"} what ${this.authorsText([by])} changed`;
    return unitText`It ${does} outside this cascade: ${outside()}. ${exits}`;
  }

  /** Who made some steps of the history, each named once, as the spec owner reads it. */
  private authorsText(by: readonly StepAuthor[]): string {
    const names = [...new Set(by.map((author) => (author.kind === "agent" ? `“${this.labelOf(author.agentId)}”` : "you")))];
    return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  }

  /** What refuses `after`, the state the project shows now, while it leaves an agent on the lists of workers of two open threads that are not parked; null for nothing. */
  private sharedWorkers(after: ProjectState): (() => UserFacingError) | null {
    const { store: project } = this.session.getSnapshot();
    const counting = (key: string): boolean => {
      const place = parseThreadKey(key);
      const thread = project.scopeWithId(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
      return thread != null && thread.resolution == null && !isParked(thread);
    };
    const byAgent = new Map<AgentId, ThreadPlace[]>();
    for (const [key, agents] of Object.entries(this.desk.kept.workers)) {
      if (!counting(key)) continue;
      for (const agentId of agents) byAgent.set(agentId, [...(byAgent.get(agentId) ?? []), parseThreadKey(key)]);
    }
    const shared = [...byAgent].filter(([, places]) => places.length > 1);
    if (shared.length === 0) return null;
    const { desk } = this.cascades;
    const shown = desk.shownState(after, { units: [], threads: shared.flatMap(([, places]) => places) });
    return () => {
      const problems = shared.map(([agentId, places]) => unitText`“${this.labelOf(agentId)}” would work on ${joinedUnitText(places.map((place) => unitText`“${desk.namedThreadLabel(place, shown)}” (thread ${place.threadId})`), " and ")}.`);
      return new UserFacingError(unitText`This is refused and changes nothing: it would bring back threads that are not parked whose workers include the same agent, and an agent works on one thread at a time. ${joinedUnitText(problems, " ")} The spec owner can take it off one of those threads' workers first.`);
    };
  }

  /** The session changed: a project that opens, and an import made in place of it, taken back or redone, brings what Delegation kept beside it. */
  sessionChanged(): void {
    const keptId = this.session.keptBesideId();
    if (keptId !== this.loadedId) {
      this.loadedId = keptId;
      this.desk.load(keptId == null ? null : this.session.keptBeside("delegation"));
      // The state it comes with may be one from before an agent was given a thread, in which the thread is frozen or resolved.
      if (keptId != null) {
        this.stop(this.desk.heldAmong(this.cascades.frozenNow));
        this.desk.endOnResolved();
      }
    }
    this.scheduleView();
  }

  /** The shown store changed: what threads and items show may have changed with it. */
  storeChanged(): void {
    this.scheduleView();
  }

  view(): DelegationView {
    const { desk } = this;
    const scopes = desk.scopes();
    const record = desk.kept;
    const waiting = desk.waiting(scopes).map((each): WaitingView => ({ ...desk.state(each), continueProblem: each.holder == null ? null : this.continueProblem(each as HeldThread) }));
    const threadAgents: Record<string, AgentId[]> = {};
    for (const assignment of record.assignments) (threadAgents[threadKey(assignment)] ??= []).push(assignment.agentId);
    const defaults: Record<string, ThreadDefaults> = {};
    const lastChanges = this.lastChanges(scopes);
    const threadReviews: Record<string, ThreadReviewView> = {};
    const openReviewRequests: Record<string, string> = {};
    const reviewRequestOwnWork: Record<string, AgentId[]> = {};
    const registerOwnWork: Record<string, AgentId[]> = {};
    for (const scope of scopes) {
      for (const register of scope.store.workflow.registerIds) registerOwnWork[`${scope.id}/${register}`] = [...desk.ownWorkAgents(null, scope.store.registerUnits(register).map(({ unitId }) => unitId), scope.store)];
      for (const thread of scope.store.threads) {
        if (thread.resolution != null) continue;
        const place = { scopeId: scope.id, threadId: thread.id };
        defaults[threadKey(place)] = this.defaultsOf(lastChanges, place, thread);
        const request = desk.openReviewRequest(place);
        if (request != null) {
          openReviewRequests[threadKey(place)] = request;
          const ask = desk.asksOf(place);
          if (ask?.kind === "review") reviewRequestOwnWork[threadKey(place)] = [...desk.ownWorkAgents(place, desk.askCovers({ scopeId: scope.id, register: thread.register }, ask))];
        }
        const { held, parts } = desk.reviewParts(place);
        if (parts.length === 0) continue;
        threadReviews[threadKey(place)] = {
          answered: desk.reviewAnswersOf(place).size > 0,
          held,
          parts: parts.map(({ scopeId, register, units, changed, givers }) => ({ scopeId, register, units: units.length, changed: changed.length, givers, ownWork: [...desk.ownWorkAgents(place, units, desk.scopes().find(({ id }) => id === scopeId)?.store)] })),
        };
      }
    }
    return {
      waiting,
      withdrawn: record.waits.flatMap((wait) => (wait.ended?.how === "withdrawn" ? [{ scopeId: wait.scopeId, threadId: wait.threadId, messageId: wait.messageId, at: wait.ended.at }] : [])),
      cancelledReviews: record.cancelledReviews,
      openReviewRequests,
      reviewRequestOwnWork,
      asks: scopes.flatMap((scope) =>
        scope.store.workflow.registerIds.flatMap((register): RegisterAsks[] => {
          const update = registerAskProblem(scope, record, desk.reviewAnswersOf, register) == null;
          const review = reviewAskProblem(scope, record, desk.reviewAnswersOf, register) == null;
          const updateAfter = stagesToUpdateAfter(scope, record, desk.reviewAnswersOf, register);
          return !update && !review && updateAfter.length === 0 ? [] : [{ scopeId: scope.id, register, update, review, updateAfter }];
        }),
      ),
      scopeAgents: record.scopeAgents,
      failures: record.failures,
      threadAgents,
      startedIn: record.startedIn,
      defaults,
      lastChanges,
      threadReviews,
      registerOwnWork,
      workers: Object.fromEntries(Object.entries(record.workers).filter(([key]) => this.desk.threadAt(parseThreadKey(key))?.resolution == null)),
      workingOn: this.workingOn(),
      autoAssign: record.autoAssign,
      sentByAutoAssign: record.sentByAutoAssign,
    };
  }

  /**
   * The latest change agents made for open cascades to each item, and to an
   * item of each register, the spec owner's changes not counting.
   */
  private lastChanges(scopes: readonly { id: string; store: Store }[]): LastChanges {
    const items: Record<string, AgentChange> = {};
    const registers: Record<string, AgentChange> = {};
    const later = (record: Record<string, AgentChange>, key: string, change: AgentChange) => {
      const was = record[key];
      if (was == null || was.at < change.at) record[key] = change;
    };
    for (const [, cascade] of this.cascades.desk.entries()) {
      for (const { by, at, changes } of cascade.writes) {
        if (by.kind !== "agent") continue;
        const change = { agentId: by.agentId, at };
        for (const { itemId, kind, after } of changes) {
          later(items, itemId, change);
          const store = scopes.find(({ id }) => id === after.scope)?.store;
          if (after.scope != null && store != null && store.workflow.isKind(kind)) later(registers, `${after.scope}/${store.workflow.registerOfKind(kind)}`, change);
        }
      }
    }
    return { items, registers };
  }

  /**
   * The agents an open thread is sent to first. For a message: the agent
   * that last answered in it for work, not for a review, or else, when no
   * agent did, the agent that last changed the item it is on or an item
   * of its register. For a Review request: the agent its latest Review
   * request was assigned to.
   */
  private defaultsOf(lastChanges: LastChanges, place: ThreadPlace, thread: Thread): ThreadDefaults {
    const send = this.desk.lastAnswerer(place) ?? lastChanger(lastChanges, place.scopeId, thread.register, thread.unitId);
    const asked = thread.messages.findLast((message) => message.author.kind === "person" && messageAsks(message)?.kind === "review");
    const review = asked == null ? null : (this.desk.assignments().find((assignment) => assignment.scopeId === place.scopeId && assignment.threadId === place.threadId && assignment.since != null && assignment.since >= (asked.at ?? ""))?.agentId ?? null);
    return { send, review };
  }

  /** Send the view once the change running now is made, when it changed. */
  private scheduleView(): void {
    if (this.viewScheduled) return;
    this.viewScheduled = true;
    queueMicrotask(() => {
      this.viewScheduled = false;
      const view = this.view();
      const sent = JSON.stringify(view);
      if (sent === this.sentView) return;
      this.sentView = sent;
      this.broadcast(view);
    });
  }

  /** What decides which tools agents have: creating a module only while the open project has modules. */
  private toolSet(): ToolSet {
    const snapshot = this.session.getSnapshot();
    const withModules = snapshot.status === "ready" && snapshot.store.modulesEnabled;
    return { desk: this.desk, cascades: this.cascades, additions: this.additions, ...(withModules ? { addModule: (name: string) => this.session.addModule(name) } : {}) };
  }

  /**
   * What an agent works on: the modules and the product level, each by its
   * id, and the threads waiting for an agent. Nothing an agent does moves
   * the spec owner's page.
   */
  private work(agent: CallingAgent): AgentWork {
    return {
      ...this.toolSet(),
      labelOf: this.labelOf,
      pointOut: (places) => this.session.pointOut(places),
      cannotTake: (agentId, scopeId, register) => {
        const taker = this.agents.registry.agent(agentId);
        if (taker == null) return "It is no longer there.";
        const why = whyCannotTake(taker, this.takeContext(scopeId, register, null));
        return why == null ? null : String(why);
      },
    };
  }

  /** Refuse work while no project is open, telling the agent what opens one. */
  private requireOpenProject(): void {
    const snapshot = this.session.getSnapshot();
    switch (snapshot.status) {
      case "ready":
        return;
      case "failed":
        throw new UserFacingError(snapshot.persistenceError);
      case "loading":
        throw new UserFacingError("The project is still opening. Try again in a moment.");
      case "elsewhere":
        throw new UserFacingError("The project is open in another tab. Ask the person to take it over in Requireganizer.");
      case "idle":
        throw new UserFacingError(
          this.session.persistence.traits.singleProject
            ? `${this.session.persistence.traits.name} holds no project yet. Ask the person to create it in Requireganizer, then call get_workflow_state.`
            : "Ask the person to open a project in Requireganizer, then call get_workflow_state.",
        );
    }
  }
}
