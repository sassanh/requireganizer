import type { AskedMove } from "history";
import { UserFacingError } from "lib/errors";

import { type ConcernedThread, type ConfirmationNote, ConfirmationNeededError } from "./desk";
import { type AssignTarget, type DelegationHostApi, type DelegationHostEvent, type DelegationView, EMPTY_DELEGATION_VIEW, type ReviewRequest } from "./host";

/** How a client sends one of Delegation's calls to its host. */
export type DelegationRequest = <Name extends keyof DelegationHostApi>(
  name: Name,
  ...args: Parameters<DelegationHostApi[Name]>
) => Promise<Awaited<ReturnType<DelegationHostApi[Name]>>>;

/** What an action concerns that the spec owner is asked to confirm: the threads whose agents it stops, and each note. */
export interface Concerned {
  threads: readonly ConcernedThread[];
  notes: readonly ConfirmationNote[];
}

/** What the spec owner is asked to confirm before an action. */
export interface ConfirmationRequest extends Concerned {
  action: string;
  /** Show what the action concerns each time that may have changed while they are asked; returns a function that stops. Null for an action nothing follows. */
  follow: ((show: (now: Concerned) => void) => () => void) | null;
}

/** Asks the spec owner to confirm; resolves to the keys of what they confirmed, or null to give the action up. */
export type Confirmer = (request: ConfirmationRequest) => Promise<string[] | null>;

/** How a move in the history, which can come to concern more while the spec owner is asked about it, is followed until they answer. */
export interface MoveFollowed {
  /** Have the host refuse the move, as the spec owner was first asked about it, as it would with nothing confirmed; changes nothing. */
  check(asked: AskedMove): Promise<void>;
  /** Run `listener` each time the project is at another step; returns a function that stops. */
  whenMoved(listener: () => void): () => void;
}

/** Show what a move concerns each time the project moved: one check at a time, and one more after it for all that moved meanwhile. Returns a function that stops. */
function follow({ check, whenMoved }: MoveFollowed, asked: AskedMove, show: (now: Concerned) => void): () => void {
  let following = true;
  let moved = false;
  let checking = false;
  const checkMoved = async () => {
    moved = true;
    if (checking) return;
    checking = true;
    while (moved && following) {
      moved = false;
      // A move refused for anything else, such as a restore point deleted meanwhile, leaves the question as it is; confirming says why.
      const now = await check(asked).then((): Concerned => ({ threads: [], notes: [] }), (error: unknown) => (error instanceof ConfirmationNeededError ? error : null));
      if (now != null && following) show(now);
    }
    checking = false;
  };
  const unsubscribe = whenMoved(() => void checkMoved());
  return () => {
    following = false;
    unsubscribe();
  };
}

/** What a store action by the spec owner does, as a confirmation names it. */
const STORE_ACTION_NAMES: Partial<Record<string, string>> = {
  writeItems: "make the change",
  restoreSigned: "return to the signed version",
  moveItems: "move the items",
  resolveThread: "resolve the thread",
  replyAsSpecOwner: "send the message",
  messageUnit: "send the message",
  openRegisterThread: "send the message",
};

/** A store action as a confirmation names it. */
export function storeActionName(name: string): string {
  return STORE_ACTION_NAMES[name] ?? "carry it out";
}

/**
 * Delegation as a client of a project host holds it: the view the host
 * sends, the spec owner's actions on threads, and the confirmation they give
 * before an action that concerns threads agents have.
 */
export class DelegationClient {
  private view: DelegationView = EMPTY_DELEGATION_VIEW;
  private confirmer: Confirmer | null = null;
  /** How many actions under way were asked each question about a move in the history, by its id: two that share one request, as a double click makes, are asked the same one. */
  private readonly askedBy = new Map<string, number>();

  constructor(
    private readonly request: DelegationRequest,
    /** Tell the client's subscribers that the view changed. */
    private readonly changed: () => void,
  ) {}

  getView = (): DelegationView => this.view;

  receive(event: DelegationHostEvent): void {
    this.view = event.view;
    this.changed();
  }

  /** Let the page ask the spec owner to confirm. */
  setConfirmer = (confirmer: Confirmer | null): void => {
    this.confirmer = confirmer;
  };

  /**
   * Carry out an action the host refuses until the spec owner confirms what
   * it concerns: ask them, then send it again with what they confirmed. What
   * it concerns may change while they are asked, so they are asked again, with
   * what it concerns then, until the host takes what they confirmed. Rejects
   * when they give it up, which changes nothing. A move in the history, which
   * `followed` follows while they are asked, is sent with the move as they
   * were first asked about it, and the host hears once that question ended
   * for every action asked it, however it did. `warned` are the keys of what
   * they were warned of before they acted, which confirms it: it is sent with
   * whatever they confirm, and never asked about.
   */
  confirmed = async <Value>(
    action: string,
    send: (confirmed?: string[], asked?: AskedMove) => Promise<Value>,
    followed?: MoveFollowed,
    warned: readonly string[] = [],
  ): Promise<Value> => {
    let confirmed: string[] | undefined = warned.length === 0 ? undefined : [...warned];
    let asked: AskedMove | undefined;
    try {
      for (;;) {
        try {
          return await send(confirmed, asked);
        } catch (error) {
          if (!(error instanceof ConfirmationNeededError)) throw error;
          const { threads, asked: move } = error;
          const notes = error.notes.filter(({ key }) => !warned.includes(key));
          // The host gives the move back as they were first asked about it, however often they are asked again.
          if (asked == null && move != null) {
            asked = move;
            this.askedBy.set(asked.question, (this.askedBy.get(asked.question) ?? 0) + 1);
          }
          if (this.confirmer == null) throw error;
          const answer = await this.confirmer({ action, threads, notes, follow: move == null || followed == null ? null : (show) => follow(followed, move, show) });
          if (answer == null) throw new UserFacingError(`Gave up: ${action}.`);
          confirmed = [...warned, ...answer];
        }
      }
    } finally {
      if (asked != null) this.leaveQuestion(asked.question);
    }
  };

  /** An action asked a question about a move in the history is done or given up; the host hears that the question ended once no other is asked it. */
  private leaveQuestion(question: string): void {
    const others = this.askedBy.get(question)! - 1;
    if (others > 0) {
      this.askedBy.set(question, others);
      return;
    }
    this.askedBy.delete(question);
    this.request("moveQuestionEnded", question).catch((error: unknown) => console.error("Could not tell the project host that a question ended.", error));
  }

  assignThread = (key: string, target: AssignTarget): Promise<void> => this.confirmed("assign the thread", (confirmed) => this.request("assignThread", key, target, confirmed));

  stopAgents = (keys: string[]): Promise<void> => this.request("stopAgents", keys);

  continueThread = (key: string): Promise<void> => this.request("continueThread", key);

  withdrawThread = (key: string): Promise<void> => this.request("withdrawThread", key);

  cancelReviewRequest = (scopeId: string, threadId: string, messageId: string): Promise<void> =>
    this.confirmed("cancel the Review request", (confirmed) => this.request("cancelReviewRequest", scopeId, threadId, messageId, confirmed));

  assignReviewRequest = (scopeId: string, threadId: string, messageId: string, target: AssignTarget): Promise<void> =>
    this.confirmed("assign the Review request", (confirmed) => this.request("assignReviewRequest", scopeId, threadId, messageId, target, confirmed));

  askToUpdate = (scopeId: string, registers: string[], target: AssignTarget | null): Promise<void> =>
    this.confirmed("ask for the update", (confirmed) => this.request("askToUpdate", scopeId, registers, target, confirmed));

  /** Send a Review request; `warned` are the keys of what the panel it is sent from warned of. */
  requestReview = (request: ReviewRequest, target: AssignTarget | null, warned: readonly string[] = []): Promise<void> =>
    this.confirmed("ask for the review", (confirmed) => this.request("requestReview", request, target, confirmed), undefined, warned);

  askToUnpark = (scopeId: string, threadId: string, target: AssignTarget | null): Promise<void> =>
    this.confirmed("ask to unpark", (confirmed) => this.request("askToUnpark", scopeId, threadId, target, confirmed));

  setAutoAssign = (scopeId: string, threadId: string, on: boolean): Promise<void> => this.request("setAutoAssign", scopeId, threadId, on);

  setSendsChoices = (scopeId: string, threadId: string, on: boolean): Promise<void> => this.request("setSendsChoices", scopeId, threadId, on);

  setScopeAgent = (scopeId: string, agentId: string | null): Promise<void> => this.request("setScopeAgent", scopeId, agentId);

  removeWorker = (key: string, agentId: string): Promise<void> => this.confirmed("take the agent off the thread's workers", (confirmed) => this.request("removeWorker", key, agentId, confirmed));
}
