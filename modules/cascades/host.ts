import type { AgentId } from "agents/record";
import { changesNothing, type StateChanges } from "history";
import { joinedUnitText, unitText, type UnitText, UserFacingError } from "lib/errors";
import type { ProjectSession } from "project-session";
import type { ProjectState } from "storage";
import type { Store } from "store";
import { type ItemHistory, type ItemVersion, parseUnitId, type ScopedReturn, type Thread, withTrialCopies } from "workflow";

import { frozenText, heldUnitText, isParked, openNotes, type ParkedChange, parkedAnnotation, removedVersion, resolvedWhileParked, sameVersion, standingReviewAnswers } from "./cascade";
import { CascadesDesk, type ParkedChangeNow, type ProjectItems } from "./desk";
import { type Overlap, type ProjectCascades } from "./holds";
import { notedUnitId } from "./notes";
import { type ChangeAuthor, type MadeChange, type ParkRequest, type RegisterAt, type ThreadPlace, threadKey } from "./record";
import { type CascadeReasons, type CascadesView, type CascadeView, EMPTY_CASCADES_VIEW, type ItemChangesView, type NamedThread, type NoteView, type ReachedThread, registerKey } from "./view";

/** What Cascades serves a project host's clients; the project protocol's host API extends it. */
export interface CascadesHostApi {
  /** Park the cascades of these threads in one step; refused while that concerns threads agents have that `confirmed` does not name. */
  parkThreads(places: ThreadPlace[], confirmed?: string[]): void;
  /**
   * Unpark a parked thread directly, its changes applying again as they
   * were. Gives the threads whose Holds unparking would reach into, which
   * are to be parked first, and unparks nothing then.
   */
  unparkThread(scopeId: string, threadId: string, confirmed?: string[]): ReachedThread[];
  /** Decide an agent's request, made in a thread, to park threads: approving it parks them all in one step. */
  decideParkRequest(scopeId: string, threadId: string, requestId: string, how: "approved" | "declined", confirmed?: string[]): void;
  /** Dismiss a finding, choice or pointer open in a thread. */
  dismissNote(scopeId: string, threadId: string, noteId: string): void;
  /** Why each unit is in a thread's cascade: each item it changed, with every change made to it for the thread, and the changed items through which it holds every other unit. */
  readCascadeReasons(scopeId: string, threadId: string): CascadeReasons;
}

/**
 * The spec owner's change is refused because it would make the Holds of
 * these threads' cascades overlap; the page offers to park those that can
 * be parked, in one step.
 */
export class HoldsReachedError extends UserFacingError {
  constructor(readonly threads: readonly ReachedThread[]) {
    super(
      `This is refused and changes nothing: it would change, put out of date or build on what more than one open thread's cascade holds, so that two cascades would hold the same items, coverages or impacts: ${threads.map(({ label }) => `“${label}”`).join(", ")}. Park ${threads.length === 1 ? "that thread" : "those threads"} first, or sign what ${threads.length === 1 ? "it holds" : "they hold"} and resolve ${threads.length === 1 ? "it" : "them"}.`,
    );
    this.name = "HoldsReachedError";
  }
}

/** What a host sends its clients of Cascades. */
export type CascadesHostEvent = { type: "cascades"; view: CascadesView };

/** An item set to a version, as unparking or a write sets it: the item, its kind, and the version it gets, null for none. */
export interface ItemSetTo {
  itemId: string;
  kind: string;
  version: ItemVersion | null;
  /** For an item it brings back, the history it had when it was taken out. */
  history?: ItemHistory;
}

/** What checking another state of the project reads of its cascades once the project shows that state. */
interface ShownCascades {
  /** What refuses the state while its open cascades that are not parked hold the same items, coverages or impacts where the project as it was keeps them apart, worded once the project is as it was again; null for nothing. */
  overlap: () => (() => UserFacingError) | null;
  /** The threads the state leaves frozen that were not, by id. */
  frozen: () => ReadonlySet<string>;
  /**
   * What the state changes outside the cascade the spec owner goes through,
   * named once the project is as it was again; null for nothing. The thread
   * is the cascade's, and a unit is where it belongs to it before or after
   * the move, so that undoing a change and redoing it are told alike.
   */
  outside: () => (() => UnitText) | null;
}

/** What a change would do to the open threads, as trying it finds: the threads whose cascades' Holds it would make overlap, and the threads it would leave frozen that are not frozen now, by id. */
export interface ThreadsEffect {
  reached: ReachedThread[];
  frozen: ReadonlySet<string>;
}

/**
 * Lets another module check the parking or unparking of threads before it
 * is carried out, with the ids of the threads it would leave frozen: it
 * throws to refuse it, such as to ask the spec owner to confirm what is not in
 * `confirmed`.
 */
export type ThreadsGuard = (places: readonly ThreadPlace[], frozen: ReadonlySet<string>, confirmed: readonly string[]) => void;

/**
 * Cascades as a project host holds it: each thread's cascade kept beside
 * the project, the rules the project follows for threads and held units,
 * parking and unparking as steps of the project's history, the gates the
 * spec owner's store actions go through, and the view clients show.
 */
export class CascadesHost {
  readonly desk: CascadesDesk;
  readonly api: CascadesHostApi;
  private readonly guards: ThreadsGuard[] = [];
  private readonly unparkGuards: ((place: ThreadPlace) => void)[] = [];
  private readonly decidedListeners = new Set<(place: ThreadPlace, request: ParkRequest) => void>();
  private sentView = "";
  private viewScheduled = false;
  /** The session's name for what it kept beside the project when Cascades last took its record from it. */
  private loadedId: string | null = null;

  constructor(
    private readonly session: ProjectSession,
    /** Send the view to every client. */
    private readonly broadcast: (view: CascadesView) => void,
  ) {
    this.desk = new CascadesDesk(
      () => {
        const snapshot = session.getSnapshot();
        return snapshot.status === "ready" ? snapshot.store : null;
      },
      (record) => session.keepBeside("cascades", record),
    );
    session.provideThreadRules(this.desk.cascadesOf);
    this.desk.subscribe(() => this.scheduleView());
    this.api = {
      parkThreads: (places, confirmed = []) => {
        const unparkable = places.filter((place) => !this.parkable(place));
        if (unparkable.length > 0) throw new UserFacingError(unitText`${joinedUnitText(unparkable.map((place) => unitText`“${this.desk.namedThreadLabel(place)}”`), ", ")} cannot be parked now: only an open thread that is not parked and whose cascade holds something can be.`);
        this.parkInStep(places, confirmed);
      },
      unparkThread: (scopeId, threadId, confirmed = []) => {
        const place = { scopeId, threadId };
        const changes = this.desk.parkedChanges(place);
        if (changes.some(({ conflicting }) => conflicting)) {
          throw new UserFacingError("Items it changed were changed again since it was parked, so it cannot unpark as it was. Ask an agent to unpark it.");
        }
        const items = changes.map(({ itemId, kind, after }) => ({ itemId, kind, version: after }));
        const { reached, frozen } = this.effectOf(place, items);
        if (reached.length > 0) return reached;
        this.checkUnparkRules(place, items);
        this.guard([place], frozen, confirmed);
        this.session.change("edit", () => this.unpark(place, items, { kind: "spec owner" }), "spec owner", undefined, `Unparked “${this.desk.threadLabel(place)}”`);
        return [];
      },
      decideParkRequest: (scopeId, threadId, requestId, how, confirmed = []) => {
        const place = { scopeId, threadId };
        const request = this.desk.cascade(place).parkRequests.find(({ id }) => id === requestId);
        if (request == null || request.decided != null) throw new UserFacingError("That request to park was decided already.");
        if (how === "approved") {
          const parkable = request.threads.filter((asked) => this.parkable(asked));
          if (parkable.length > 0) this.parkInStep(parkable, confirmed);
        }
        const decided = this.desk.decideParkRequest(place, requestId, how);
        for (const listener of this.decidedListeners) listener(place, decided);
      },
      dismissNote: (scopeId, threadId, noteId) => this.desk.dismiss({ scopeId, threadId }, noteId),
      readCascadeReasons: (scopeId, threadId) => ({ changes: this.cascadeChanges({ scopeId, threadId }), heldThrough: Object.fromEntries(this.live().heldThrough(threadId)) }),
    };
  }

  /** Let another module check each parking and unparking of threads before it is carried out. */
  guardThreads(guard: ThreadsGuard): void {
    this.guards.push(guard);
  }

  /** Let another module refuse each unparking of a thread, by whoever asks it. */
  guardUnparking(guard: (place: ThreadPlace) => void): void {
    this.unparkGuards.push(guard);
  }

  private guard(places: readonly ThreadPlace[], frozen: ReadonlySet<string>, confirmed: readonly string[]): void {
    for (const guard of this.guards) guard(places, frozen, confirmed);
  }

  /** Hear of each request to park that the spec owner decided, with the thread it was made in. */
  onParkRequestDecided(listener: (place: ThreadPlace, request: ParkRequest) => void): () => void {
    this.decidedListeners.add(listener);
    return () => this.decidedListeners.delete(listener);
  }

  /** The open project's cascades. */
  private live(): ProjectCascades {
    return this.desk.live();
  }

  /** Whether a thread can be parked now: it is open, not parked, and its cascade's Hold is not empty. */
  parkable(place: ThreadPlace): boolean {
    const live = this.live();
    const open = live.open(place.threadId);
    return open != null && open.place.scopeId === place.scopeId && open.parked == null && live.holdOf(place.threadId) != null;
  }

  // Parking and unparking.

  /** Park the cascades of these threads in one step of the project's history; refused while that concerns threads agents have that `confirmed` does not name. */
  private parkInStep(places: readonly ThreadPlace[], confirmed: readonly string[]): void {
    const { frozenNow } = this;
    const frozen = this.live().project.tried(() => this.parkAll(places), () => this.newlyFrozen(frozenNow));
    this.guard(places, frozen, confirmed);
    const labels = places.map((place) => `“${this.desk.threadLabel(place)}”`).join(", ");
    this.session.change("edit", () => this.park(places), "spec owner", undefined, `Parked ${labels}`);
  }

  /**
   * Park the cascades of these threads: each unsigned change of each goes
   * back out of the spec, every item to its version before the cascade's
   * change, or to the version its signature covers where the cascade's
   * change reached it, an item it added taken out and an item it removed
   * brought back; the thread keeps each such change as a pair. Signed
   * changes stay, and so do the items they put out of date: a thread with
   * no unsigned change sets nothing aside, and only stops holding. Every
   * pair is worked out before any item goes back, so the cascades, which
   * never overlap, go back together. Refused, changing nothing, when an
   * item going back would close a dependency cycle.
   */
  park(places: readonly ThreadPlace[]): void {
    this.live().project.takenBackOnFailure(() => this.parkAll(places));
  }

  private parkAll(places: readonly ThreadPlace[]): void {
    const live = this.live();
    const plans = places.map((place) => {
      const open = live.open(place.threadId);
      if (open == null || open.place.scopeId !== place.scopeId) throw new UserFacingError(unitText`“${this.desk.namedThreadLabel(place)}” is no longer open.`);
      if (open.parked != null) throw new UserFacingError(unitText`“${this.desk.namedThreadLabel(place)}” is parked already.`);
      if (live.holdOf(place.threadId) == null) throw new UserFacingError(unitText`“${this.desk.namedThreadLabel(place)}” holds nothing to park.`);
      // An item a change added is taken out, so its pair keeps its history to bring back with it.
      const pairs = live.unsignedChanges(place.threadId).map((pair): ParkedChange => {
        const item = pair.before == null ? live.storeOfItem(pair.itemId)?.storedIndex.get(pair.itemId)?.item : undefined;
        return item == null ? pair : { ...pair, history: { addedAt: item.addedAt, versions: item.history } };
      });
      return { open, pairs };
    });
    this.returnAll(plans.flatMap(({ pairs }) => pairs.map(({ itemId, kind, before }) => ({ itemId, kind, version: before }))));
    for (const { open, pairs } of plans) {
      const { key, value } = parkedAnnotation(pairs);
      open.store.annotateThread(open.thread.id, key, value);
    }
  }

  /**
   * Set items to versions, each in the module or the product level its
   * version is of, in the register holding it or else the one holding its
   * kind, taking it out of the module holding it now if that is another; an
   * item with no version is taken out.
   */
  private returnAll(items: readonly ItemSetTo[]): void {
    const returns = this.returnsOf(items);
    returns[0]?.scope.returnItems(returns);
  }

  /** Where setting items to versions puts each, as `returnAll` does it. */
  private returnsOf(items: readonly ItemSetTo[]): (ScopedReturn & { scope: Store })[] {
    const live = this.live();
    return items.flatMap(({ itemId, kind, version, history }) => {
      const holder = live.storeOfItem(itemId);
      const target = version?.scope == null ? holder : live.storeWithId(version.scope);
      if (target == null) {
        if (version != null) throw new UserFacingError("A module a parked change is of is no longer part of the project.");
        return [];
      }
      const register = target.storedIndex.get(itemId)?.register ?? target.workflow.registerOfKind(kind);
      return [
        ...(holder != null && holder !== target ? [{ scope: holder, entry: { id: itemId, kind, register, version: null } }] : []),
        { scope: target, entry: { id: itemId, kind, register, version, history: history ?? null } },
      ];
    });
  }

  /**
   * What setting items to versions for a thread's cascade, as a write or
   * unparking for it sets them, would do to the other open threads: tried on
   * the project itself, every change then taken back, with the items that
   * change counted among the cascade's unsigned changes and the cascade
   * holding though it is parked. A Hold is worked out again whole, so a
   * change reaching another Hold through items resting on it, items it puts
   * out of date or a coverage counts as much as one of its items. Each thread
   * whose cascade's Hold would overlap this one's is named, with whether it
   * can be parked.
   */
  effectOf(place: ThreadPlace, items: readonly ItemSetTo[]): ThreadsEffect {
    const live = this.live();
    const key = threadKey(place);
    const changes = items.flatMap(({ itemId, kind, version }): MadeChange[] => {
      const before = live.versionOf(itemId);
      return sameVersion(before, version) ? [] : [{ itemId, kind, before, after: version ?? removedVersion(before!) }];
    });
    const { frozenNow } = this;
    const overlapsNow = live.overlapsNow();
    const held = live.holds();
    const { overlaps, frozen } = this.live().project.tried(
      () => {
        this.returnAll(items);
        if (this.isParked(place)) this.annotateUnparked(place);
      },
      () => ({
        overlaps: live.overlaps(new Map([[key, changes.map(({ itemId }) => itemId)]]), new Set([key]), held),
        frozen: this.desk.counting([{ place, changes }], () => this.newlyFrozen(frozenNow)),
      }),
    );
    return { reached: this.newlyOverlapping(overlapsNow, overlaps, key), frozen };
  }

  /** The threads frozen now, by id. */
  get frozenNow(): ReadonlySet<string> {
    return new Set(this.live().frozenNow().keys());
  }

  /**
   * The threads a change leaves frozen, by id: those frozen in `after`, the
   * project's cascades as the change leaves them, and not in `before`. Every
   * change after which a thread can be frozen is compared here, whichever way
   * it is made.
   */
  private newlyFrozen(before: ReadonlySet<string>): ReadonlySet<string> {
    return new Set([...this.live().frozenNow().keys()].filter((threadId) => !before.has(threadId)));
  }

  /** Whether the spec owner can go through the cascade of a thread: it is open and not parked. */
  canGoThrough(place: ThreadPlace): boolean {
    const open = this.live().open(place.threadId);
    return open != null && open.parked == null;
  }

  /**
   * Check showing `after`, another state of the project: read while the
   * project is as it was, it gives what to read once the project shows that
   * state. `goneThrough` is the cascade the spec owner goes through, by its
   * thread, with what the state changes; null for none.
   */
  checkShowing(after: ProjectState, goneThrough: { place: ThreadPlace; changes: StateChanges } | null): ShownCascades {
    const { desk, frozenNow } = this;
    const overlapsNow = this.live().overlapsNow();
    const outsideNow = goneThrough == null ? [] : desk.outsideOf(goneThrough.place, goneThrough.changes.units, this.live());
    return {
      overlap: () => {
        const keys = new Set([...this.live().overlapsNow()].flatMap(([pair, { keys: both }]) => (overlapsNow.has(pair) ? [] : both)));
        if (keys.size === 0) return null;
        const places = this.live().allOpen().flatMap(({ key, place }) => (keys.has(key) ? [place] : []));
        const shown = desk.shownState(after, { units: [], threads: places });
        return () => new UserFacingError(unitText`This is refused and changes nothing: it would bring back threads whose cascades hold the same items, coverages or impacts: ${joinedUnitText(places.map((place) => unitText`“${desk.namedThreadLabel(place, shown)}” (thread ${place.threadId})`), ", ")}.`);
      },
      frozen: () => this.newlyFrozen(frozenNow),
      outside: () => {
        if (goneThrough == null) return null;
        const { place, changes } = goneThrough;
        const outside = {
          ...changes,
          units: desk.outsideOf(place, outsideNow, this.live()),
          threads: changes.threads.filter(({ threadId }) => threadId !== place.threadId),
        };
        if (changesNothing(outside)) return null;
        const shown = desk.shownState(after, outside);
        return () => desk.namedChanges(outside, shown);
      },
    };
  }

  /** The threads of the overlaps in `after` that `before` does not have, apart from the thread with key `acting`, named, with whether each can be parked. */
  private newlyOverlapping(before: ReadonlyMap<string, Overlap>, after: ReadonlyMap<string, Overlap>, acting: string | null): ReachedThread[] {
    const live = this.live();
    const keys = new Set([...after].flatMap(([pair, { keys: both }]) => (before.has(pair) ? [] : both.filter((key) => key !== acting))));
    return live.allOpen().flatMap(({ key, place }) => (keys.has(key) ? [{ ...place, label: this.desk.threadLabel(place), parkable: this.parkable(place) }] : []));
  }

  /** Refuse an agent's setting items to versions for a thread when other cascades' Holds do, naming their threads and what it can do. Gives the threads it would leave frozen, by id. */
  checkWrite(place: ThreadPlace, items: readonly ItemSetTo[]): ReadonlySet<string> {
    const { reached, frozen } = this.effectOf(place, items);
    if (reached.length === 0) return frozen;
    const named = (threads: readonly ReachedThread[]) => threads.map(({ label, threadId }) => `“${label}” (thread ${threadId})`).join(", ");
    const parkable = reached.filter((thread) => thread.parkable);
    const signed = reached.filter((thread) => !thread.parkable);
    throw new UserFacingError([
      `This is refused and changes nothing: it would change, put out of date or build on what other open threads' cascades hold, so that their cascades and this thread's would hold the same items, coverages or impacts: ${named(reached)}.`,
      ...(parkable.length === 0 ? [] : [`Ask the spec owner in your thread, or ask for ${named(parkable)} to be parked with request_parking, then send it again once parked.`]),
      ...(signed.length === 0 ? [] : [`${named(signed)} cannot be parked now: ask the spec owner in your thread.`]),
    ].join(" "));
  }

  /**
   * Refuse an agent's unparking of a parked thread with each item it parked
   * set to the version `items` gives it: when `checkUnparkRules` refuses it, or
   * when its Hold, worked out again from its changes, would overlap another
   * cascade's Hold. Changes nothing. Gives the threads it would leave frozen,
   * by id.
   */
  checkUnpark(place: ThreadPlace, items: readonly ItemSetTo[]): ReadonlySet<string> {
    this.checkUnparkRules(place, items);
    return this.checkWrite(place, items);
  }

  /**
   * Refuse unparking a parked thread, whoever asks it, when another module
   * refuses it, or when an item would break the rules a write checks, apart
   * from the stage rule and the refusal of what its parked version already
   * named of an archived module, tried on copies of the modules and the product level
   * the items go to, standing together in one trial of the project, so an
   * item reads the items returning beside it. Changes nothing.
   */
  private checkUnparkRules(place: ThreadPlace, items: readonly ItemSetTo[]): void {
    const parked = new Map(this.desk.parkedChanges(place).map((change) => [change.itemId, change]));
    for (const guard of this.unparkGuards) guard(place);
    const returns = this.returnsOf(items).filter(({ entry }) => entry.version != null);
    const byStore = new Map<Store, string[]>();
    for (const { scope, entry } of returns) byStore.set(scope, [...(byStore.get(scope) ?? []), entry.id]);
    const problems = withTrialCopies([...byStore.keys()], (copyOf) => {
      const tried = returns.map(({ scope, entry }) => ({ scope: copyOf(scope), entry }));
      tried[0]?.scope.returnItems(tried);
      return [...byStore].flatMap(([store, ids]) =>
        copyOf(store).itemProblems(
          ids,
          (id) => {
            const now = store.locate(id);
            return now == null ? new Set() : store.heldLinks(now.item);
          },
          (id) => {
            const change = parked.get(id);
            return change == null ? new Set() : store.linksHeldBy(change.kind, change.after, id);
          },
        ),
      );
    });
    if (problems.length > 0) throw new UserFacingError(joinedUnitText(problems, "\n"));
  }

  /**
   * Unpark a parked thread, setting each item it parked to the version
   * `items` gives it, as an agent or the spec owner chose them, once what
   * could refuse it was checked. It takes its Hold again; the change of each
   * item joins its cascade, with the reply that tells of it, if any, and the
   * registers that reply marks done. An agent made only the changes it gave a
   * new version: each other one comes back as the spec owner's, who asked for
   * the unparking.
   */
  unpark(place: ThreadPlace, items: readonly ItemSetTo[], by: ChangeAuthor, messageId: string | null = null, done: readonly RegisterAt[] = []): void {
    const live = this.live();
    const changes: MadeChange[] = items.flatMap(({ itemId, kind, version }) => {
      const now = live.versionOf(itemId);
      return version == null || sameVersion(now, version) ? [] : [{ itemId, kind, before: now, after: version }];
    });
    // An item parking took out comes back with the history it had then.
    const parked = this.desk.parkedChanges(place);
    const kept = new Map(parked.flatMap(({ itemId, history }) => (history == null ? [] : [[itemId, history] as const])));
    const asParked = ({ itemId, after }: MadeChange) => parked.some((change) => change.itemId === itemId && sameVersion(change.after, after));
    this.returnAll(items.map((item) => (kept.has(item.itemId) ? { ...item, history: kept.get(item.itemId)! } : item)));
    this.annotateUnparked(place);
    this.desk.noteWork(place, { kind: "spec owner" }, messageId, changes.filter(asParked));
    this.desk.noteWork(place, by, messageId, changes.filter((change) => !asParked(change)), { notes: [], withdrawn: [], reviewAnswer: null, done });
  }

  /** Take away the annotation a thread is parked with. */
  private annotateUnparked(place: ThreadPlace): void {
    const { key, value } = parkedAnnotation(null);
    this.live().open(place.threadId)!.store.annotateThread(place.threadId, key, value);
  }

  // The spec owner's store actions.

  /**
   * Refuse a store action of the spec owner's that a cascade refuses: a
   * message in a parked or a frozen thread, opening a thread on a unit a
   * cascade holds, and resolving an open thread whose cascade holds what is
   * not signed. Gives what the project holds before the action, for
   * `storeActionDone`.
   */
  clearStoreAction(store: Store, name: string, args: readonly unknown[]): ProjectItems {
    const live = this.live();
    const refuseMessage = (thread: Thread | undefined) => {
      if (thread == null || thread.resolution != null) return;
      if (isParked(thread)) throw new UserFacingError("The thread is parked: it takes nothing but a request to unpark it. Unpark it, or ask an agent to unpark it.");
      const holder = live.frozenBy(thread.id);
      if (holder != null) throw new UserFacingError(frozenText(this.desk.namedThreadLabel(holder.place)));
    };
    const threadNamed = (id: unknown) => (typeof id === "string" ? store.threads.find((thread) => thread.id === id) : undefined);
    switch (name) {
      case "replyAsSpecOwner":
        refuseMessage(threadNamed(args[0]));
        break;
      case "messageUnit": {
        if (typeof args[0] !== "string") break;
        const open = store.openThreadOf(args[0]);
        const holder = live.holdOfUnit(args[0])?.cascade ?? null;
        if (open == null && holder != null) {
          throw new UserFacingError(heldUnitText(this.desk.namedThreadLabel(holder.place)));
        }
        refuseMessage(open ?? undefined);
        break;
      }
      case "resolveThread": {
        const thread = threadNamed(args[0]);
        const problem = thread == null || isParked(thread) ? null : this.desk.resolveProblem({ scopeId: this.scopeIdOf(store), threadId: thread.id });
        if (problem != null) throw new UserFacingError(problem);
        break;
      }
    }
    return this.desk.snapshot();
  }

  /**
   * Carry out a store action of the spec owner's, `action`, on the project,
   * `before` being what `clearStoreAction` gave: refused, with every change
   * it made taken back, when it would make two cascades' Holds overlap,
   * each item it changes counted among the changes of the cascade it
   * joins, naming the threads it would make overlap.
   */
  heldApart<Result>(before: ProjectItems, action: () => Result): Result {
    return this.live().project.takenBackOnFailure(() => {
      const result = action();
      const reached = this.reachedBySpecOwner(before);
      if (reached.length > 0) throw new HoldsReachedError(reached);
      return result;
    });
  }

  /**
   * Refuse a change of the spec owner's to the project, such as archiving a
   * module or bringing one back, as `heldApart` refuses a store action,
   * trying it and taking it back: while it would make two cascades' Holds
   * overlap. Changes nothing. Gives the threads it would leave frozen, by id.
   */
  checkChangedProject(change: () => void): ReadonlySet<string> {
    const { frozenNow } = this;
    const overlapsNow = this.live().overlapsNow();
    const held = this.live().holds();
    const { overlaps, frozen } = this.live().project.tried(change, () => ({ overlaps: this.live().overlaps(new Map(), new Set(), held), frozen: this.newlyFrozen(frozenNow) }));
    const reached = this.newlyOverlapping(overlapsNow, overlaps, null);
    if (reached.length > 0) throw new HoldsReachedError(reached);
    return frozen;
  }

  /** Refuse a store action of the spec owner's as `heldApart` would, trying it and taking it back, before anything else is done for it. Changes nothing. Gives the threads it would leave frozen, by id. */
  checkHeldApart(before: ProjectItems, action: () => unknown): ReadonlySet<string> {
    const { reached, frozen } = this.live().project.tried(action, (): ThreadsEffect => {
      const joined = this.desk.specOwnerJoins(before);
      return { reached: this.reachedBySpecOwner(before, joined), frozen: this.desk.counting([...joined.byThread.values()], () => this.newlyFrozen(before.frozen)) };
    });
    if (reached.length > 0) throw new HoldsReachedError(reached);
    return frozen;
  }

  /** The threads whose cascades would hold what another's holds once the spec owner's changes made since `before` join the cascades they join. */
  private reachedBySpecOwner(before: ProjectItems, joined = this.desk.specOwnerJoins(before)): ReachedThread[] {
    if (!joined.changedAny) return [];
    const changing = new Map([...joined.byThread].map(([key, { changes }]) => [key, changes.map(({ itemId }) => itemId)]));
    return this.newlyOverlapping(before.overlaps, this.live().overlaps(changing, new Set(), before.holds), null);
  }

  /** A store action of the spec owner's was carried out: each change joins the cascade whose Hold it changes, builds on or puts out of date. */
  storeActionDone(before: ProjectItems): void {
    this.desk.joinSpecOwnerChanges(before);
  }

  private scopeIdOf(store: Store): string {
    return this.live().project.idOf(store);
  }

  /** The note listing each finding, choice and pointer still open in a thread, which resolving it closes; null when nothing is open. */
  openNotesText(place: ThreadPlace): UnitText | null {
    const thread = this.desk.threadAt(place);
    if (thread == null) return null;
    const open = openNotes(thread, this.desk.cascade(place));
    if (open.length === 0) return null;
    // Named from the thread's module or product level, so a unit of another one carries its name.
    const store = this.live().storeWithId(place.scopeId);
    const labelOf = (unitId: string) => (store == null ? "a removed unit" : { ...store.namedUnit(unitId), scopeId: place.scopeId });
    const said = (text: string) => (store == null ? text : store.namedText(text));
    const recheck = (noted: Parameters<CascadesDesk["changedSince"]>[0]) => (this.desk.changedSince(noted) ? " (changed since: recheck)" : "");
    const named = open.map(({ body }) => {
      switch (body.kind) {
        case "finding":
          return unitText`the finding on ${labelOf(notedUnitId(body))}${recheck(body)}: ${said(body.how)}`;
        case "choice":
          return unitText`the choice on ${labelOf(notedUnitId(body))}${recheck(body)}: ${said(body.choice)}`;
        case "pointer":
          return unitText`the pointer “${body.text}” to ${joinedUnitText(body.places.map(({ unitId }) => labelOf(unitId)), ", ")}`;
      }
    });
    return unitText`Resolving it closes what is still open in it: ${joinedUnitText(named, "; ")}.`;
  }

  // The view.

  /** The session changed: a project that opens, and an import made in place of it, taken back or redone, brings its cascades. */
  sessionChanged(): void {
    const keptId = this.session.keptBesideId();
    if (keptId !== this.loadedId) {
      this.loadedId = keptId;
      this.desk.load(keptId == null ? null : this.session.keptBeside("cascades"));
    }
    this.scheduleView();
  }

  /** The shown store changed: what cascades hold may have changed with it. */
  storeChanged(): void {
    this.scheduleView();
  }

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

  view(): CascadesView {
    const snapshot = this.session.getSnapshot();
    if (snapshot.status !== "ready") return EMPTY_CASCADES_VIEW;
    const project = snapshot.store;
    const live = this.desk.cascadesOf(project);
    const cascades: CascadeView[] = [];
    const resolvedOn: CascadesView["resolvedOn"] = {};
    for (const store of project.scopesTakingPart) {
      const scopeId = project.idOf(store);
      for (const thread of store.threads) {
        const shown = this.cascadeView(live, scopeId, thread);
        if (shown != null) cascades.push(shown);
        if (thread.resolution == null || shown == null) continue;
        for (const itemId of shown.changed) if (itemId !== thread.unitId) (resolvedOn[itemId] ??= []).push({ scopeId, threadId: thread.id });
      }
    }
    const holds: CascadesView["holds"] = {};
    const closedToWrites: CascadesView["closedToWrites"] = {};
    const closedToSigning: CascadesView["closedToSigning"] = {};
    for (const hold of live.holds()) {
      const { place } = hold.cascade;
      const label = this.desk.threadLabel(place);
      for (const unitId of hold.units.keys()) {
        holds[unitId] = { ...place, label };
        const signing = live.closedToSigning(unitId);
        if (signing != null) closedToSigning[unitId] = String(signing);
      }
      const reasons: Record<string, string> = {};
      for (const store of new Set(hold.units.values())) {
        const scopeId = project.idOf(store);
        for (const register of store.workflow.registerIds) {
          const reason = live.closedToWrites(scopeId, place.threadId, register);
          if (reason != null) reasons[registerKey(scopeId, register)] = String(reason);
        }
      }
      if (Object.keys(reasons).length > 0) closedToWrites[place.threadId] = reasons;
    }
    const nonBlocking = live.allOpen().flatMap(({ thread }) => (live.blocksWhatItIsOn(thread.id) ? [] : [thread.id]));
    const frozen = Object.fromEntries([...live.frozenNow()].map(([threadId, holder]) => [threadId, { ...holder.place, label: this.desk.threadLabel(holder.place) }]));
    return { cascades, holds, resolvedOn, frozen, nonBlocking, closedToWrites, closedToSigning, keptItems: [...live.keptItems()] };
  }

  /** A thread's cascade as the page shows it; null for one with nothing to show. */
  private cascadeView(live: ProjectCascades, scopeId: string, thread: Thread): CascadeView | null {
    const place = { scopeId, threadId: thread.id };
    const cascade = this.desk.cascade(place);
    const open = live.open(thread.id);
    // A resolved thread keeps counting each item it changed, whatever changed the item since.
    const changed = thread.resolution == null ? this.desk.changedOf(place).map(({ itemId }) => itemId) : this.desk.changedByResolved(place);
    const notes = this.desk.openNotes(place).map((note): NoteView => {
      const { body } = note;
      const said = { id: note.id, scopeId, threadId: thread.id, messageId: note.messageId, agentId: note.agentId, at: note.at };
      if (body.kind === "pointer") return { ...said, body: { kind: "pointer", places: body.places, text: body.text }, recheck: false, ownWork: false };
      const content = body.kind === "finding" ? { kind: "finding" as const, rule: body.rule, how: body.how } : { kind: "choice" as const, choice: body.choice };
      return { ...said, body: { ...content, unitId: notedUnitId(body), itemId: body.itemId }, recheck: this.desk.changedSince(body), ownWork: body.ownWork === true };
    });
    const proposed = this.desk.proposed(place).map(({ unitId, covers, ownWork, answer }) => ({
      unitId,
      itemId: parseUnitId(unitId).itemId,
      covers,
      ownWork: ownWork === true,
      answer: { messageId: answer.messageId, agentId: answer.agentId },
    }));
    const reviewAnswers = standingReviewAnswers(thread, cascade).map(({ messageId }) => messageId);
    const parked = open?.parked ?? null;
    const view: CascadeView = {
      scopeId,
      threadId: thread.id,
      register: thread.register,
      changed,
      notes,
      proposed,
      waiting: this.desk.waiting(place),
      reviewAnswers,
      offered: open != null && parked == null && proposed.length > 0,
      unfinished: parked != null || notes.length > 0 || this.desk.unsignedHeld(place).length > 0,
      parkable: this.parkable(place),
      parked: parked == null ? null : { changes: parked.length, unparksDirectly: parked.every(({ itemId, before }) => sameVersion(live.versionOf(itemId), before)) },
      resolvedWhileParked: resolvedWhileParked(thread),
      parkRequests: cascade.parkRequests.map((request) => ({ ...request, threads: request.threads.map((asked) => ({ ...asked, label: this.desk.threadLabel(asked) })) })),
      ...this.desk.work(place),
    };
    const shows = changed.length > 0 || notes.length > 0 || proposed.length > 0 || reviewAnswers.length > 0 || parked != null || view.resolvedWhileParked || view.parkRequests.length > 0 || view.unfinished;
    return shows ? view : null;
  }

  /** Each item a thread's cascade has changed, with its version before the cascade's change and every change made to it for the thread. */
  private cascadeChanges(place: ThreadPlace): ItemChangesView[] {
    const thread = this.desk.threadAt(place);
    if (thread == null) return [];
    const cascade = this.desk.cascade(place);
    const live = this.live();
    const replies = thread.messages.filter((message) => message.author.kind === "agent");
    const replyFor = (by: ChangeAuthor, at: string, messageId: string | null): string | null =>
      messageId ?? (by.kind === "agent" ? (replies.find((message) => message.author.kind === "agent" && message.author.agentId === by.agentId && (message.at ?? "") >= at)?.id ?? null) : null);
    // A change is one of the cascade's while it is a step of the run its item's version now came out of; a step an undo took back is not.
    return this.desk.changedOf(place).map(({ itemId, kind, before, reached }) => {
      const steps = [before, ...reached];
      const inRun = (change: MadeChange) => steps.some((version) => sameVersion(version, change.before)) && reached.some((version) => sameVersion(version, change.after));
      return {
        itemId,
        kind,
        before,
        changes: cascade.writes.flatMap(({ by, at, messageId, changes }) => (changes.some((change) => change.itemId === itemId && inRun(change)) ? [{ by, at, replyId: replyFor(by, at, messageId) }] : [])),
      };
    });
  }

  // What agents ask through Delegation.

  /** An agent's request, in a thread it has, that other threads be parked; refused for a thread that cannot be parked now. Returns the threads, named. */
  requestParking(place: ThreadPlace, agentId: AgentId, threads: readonly ThreadPlace[]): NamedThread[] {
    if (threads.length === 0) throw new UserFacingError("Name the threads to park.");
    const problems = threads.flatMap((asked) => {
      if (threadKey(asked) === threadKey(place)) return ["A thread is not parked at its own request."];
      return this.parkable(asked) ? [] : [`“${this.desk.threadLabel(asked)}” (thread ${asked.threadId}) is not open with something its cascade holds, or is parked already.`];
    });
    if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    this.desk.requestParking(place, agentId, threads);
    return threads.map((asked) => ({ ...asked, label: this.desk.threadLabel(asked) }));
  }

  /** A parked thread's parked changes, each with its item's version now and whether it conflicts. */
  parkedChanges(place: ThreadPlace): ParkedChangeNow[] {
    return this.desk.parkedChanges(place);
  }

  /** Whether a thread is open and parked. */
  isParked(place: ThreadPlace): boolean {
    return this.desk.isParked(place);
  }

  /** Whether a thread is open and parked with a change of an item of a module or the product level, or one that unparking puts there. */
  parkedWithItemOf(place: ThreadPlace, scopeId: string): boolean {
    const live = this.live();
    const scope = live.storeWithId(scopeId);
    return this.isParked(place) && this.parkedChanges(place).some(({ itemId, after }) => after.scope === scopeId || live.storeOfItem(itemId) === scope);
  }

  /** Why an open thread is frozen, naming the thread whose cascade holds what it is on; null for a thread that is not frozen. */
  frozen(place: ThreadPlace): UnitText | null {
    const holder = this.live().frozenBy(place.threadId);
    return holder == null ? null : frozenText(this.desk.namedThreadLabel(holder.place));
  }
}
