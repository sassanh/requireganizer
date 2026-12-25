import { UserFacingError } from "lib/errors";
import type { Address, PieceStore } from "storage";
import { newId } from "utilities";
import { unitInPlaceOf } from "workflow";

import { ownTimeZone } from "./calendar";
import { changesInBoth, changesNothing, type LiveStoreOf, type ModelNowOf, type StateChanges, StateComparer, type StateDifference } from "./difference";
import { type FocusPlace, inPageOrder, type MovedFocus, type ScopeRank, type UnitPlace } from "./focus";
import {
  automaticRestorePointDue,
  changesWholeProject,
  type ChangeKind,
  currentTarget,
  EMPTY_HISTORY,
  heldStates,
  type HistoryMove,
  type HistoryPosition,
  historyPosition,
  historyRoots,
  goToMove,
  keptStep,
  listedSteps,
  type ListedSteps,
  movedSince,
  type ProjectHistory,
  pruned,
  redoMove,
  startState,
  type StepAuthor,
  type StepListTarget,
  undoMove,
  withoutRestorePoints,
  withRestorePoint,
  withRestorePointPinned,
  withStep,
} from "./history";
import { automaticRestorePointsToDelete, keptRestorePoints, listedRestorePoints, type ListedRestorePoint, type RestorePoint } from "./restorePoints";

/** An earlier state of the project a page shows without bringing it back: one the list of steps goes to, or a restore point. */
export type PreviewTarget = StepListTarget | { kind: "restore point"; id: string };

/** A change as its step records it. */
export interface RecordedChange {
  kind: ChangeKind;
  /** What the change was, in the words of the module that owns what it changed; null for a change the kind names alone. */
  description: string | null;
  by: StepAuthor;
  focus: FocusPlace | null;
  before: Address;
  after: Address;
  startedAt: Date;
}

/**
 * The history of one open project: its steps, the state it is at and its
 * restore points, over the pieces the session holds. Every change to the
 * history goes through here; the session writes `history` whenever it
 * changes, and cleans storage up once `takeGaveWay` says steps or restore
 * points gave way.
 */
export class HistoryKeeper {
  private current: ProjectHistory;
  private nextSequence: number;
  private gaveWay = false;
  /**
   * The questions about a move in the history the spec owner has not
   * answered yet, by id, each with the connection it was asked through. No
   * step gives way while there is one. They are not stored.
   */
  private readonly openQuestions = new Map<string, string>();
  private readonly comparer: StateComparer;

  constructor(
    pieces: PieceStore,
    history: ProjectHistory = EMPTY_HISTORY,
  ) {
    this.current = history;
    this.nextSequence = Math.max(0, ...history.steps.map(({ sequence }) => sequence)) + 1;
    this.comparer = new StateComparer(pieces);
  }

  /** The history as it is now; a new object whenever it changes. */
  get history(): ProjectHistory {
    return this.current;
  }

  get position(): HistoryPosition {
    return historyPosition(this.current);
  }

  /** Where the project is in the list of steps; null while no step is kept. */
  get currentTarget(): StepListTarget | null {
    return currentTarget(this.current);
  }

  /** The state the project is at; null before it was first opened. */
  get currentState(): Address | null {
    return this.current.currentState;
  }

  /** The states undo, redo and going to a step reach, whose pieces a session holds. */
  heldStates(): Address[] {
    return heldStates(this.current);
  }

  /** Every state the history keeps, restore points included. */
  roots(): Address[] {
    return historyRoots(this.current);
  }

  /** The restore points' states. */
  restorePointStates(): Address[] {
    return this.current.restorePoints.map(({ state }) => state);
  }

  /** Whether steps or restore points gave way since this was last asked. */
  takeGaveWay(): boolean {
    const gaveWay = this.gaveWay;
    this.gaveWay = false;
    return gaveWay;
  }

  /** The time zone the keeping rule reads calendar periods in: the one a page reported, else this machine's. */
  private timeZone(): string {
    return this.current.timeZone ?? ownTimeZone();
  }

  /** Take the time zone a page reported; false when the history already had it. */
  takeTimeZone(timeZone: string): boolean {
    if (this.current.timeZone === timeZone) return false;
    this.current = { ...this.current, timeZone };
    return true;
  }

  /** The project is shown at a state without a step, as on opening. */
  showsState(address: Address): void {
    this.current = { ...this.current, currentState: address };
  }

  /** Let go of the automatic restore points the keeping rule no longer keeps. */
  applyKeepingRule(): void {
    const deleted = automaticRestorePointsToDelete(this.current.restorePoints, new Date(), this.timeZone());
    if (deleted.size === 0) return;
    this.current = withoutRestorePoints(this.current, deleted);
    this.gaveWay = true;
  }

  /**
   * Record a change as one step, preceded by an automatic restore point of
   * the state before it when none was made in the hour before, with what it
   * changed.
   */
  record(change: RecordedChange): void {
    if (automaticRestorePointDue(this.current, change.startedAt)) {
      this.current = withRestorePoint(this.current, {
        id: newId(),
        state: change.before,
        at: change.startedAt.toISOString(),
        name: null,
        pinned: false,
      });
      this.applyKeepingRule();
    }
    const grown = withStep(this.current, {
      id: newId(),
      sequence: this.nextSequence,
      before: change.before,
      after: change.after,
      at: new Date().toISOString(),
      kind: change.kind,
      description: change.description,
      by: change.by,
      focus: change.focus,
      change: this.readable(change.before, change.after, () => this.comparer.stored(change.before, change.after)),
    });
    this.nextSequence += 1;
    this.current = this.openQuestions.size > 0 ? grown : pruned(grown);
    if (this.current !== grown) this.gaveWay = true;
  }

  /** The spec owner is asked, or asked again, about a move in the history through a connection. */
  questionAsked(question: string, connection: string): void {
    this.openQuestions.set(question, connection);
  }

  /** The spec owner answered a question or gave it up; nothing for one that is not open. */
  questionEnded(question: string): void {
    this.openQuestions.delete(question);
  }

  /** A connection ended, and with it every question asked through it. */
  connectionEnded(connection: string): void {
    for (const [question, askedThrough] of this.openQuestions) if (askedThrough === connection) this.openQuestions.delete(question);
  }

  /** Undo the current step, or the one `step` names, wherever the project is; throws when that is no longer kept. */
  undo(step: string | null = null): HistoryMove | null {
    return undoMove(this.current, step);
  }

  /** Redo the step after the current one the project was most recently at, or the one `step` names, wherever the project is; throws when that is no longer kept. */
  redo(step: string | null = null): HistoryMove | null {
    return redoMove(this.current, step);
  }

  /** Go to a kept step, on any branch, or to the start; throws when that state is no longer kept. */
  goTo(target: StepListTarget): HistoryMove {
    return goToMove(this.current, target);
  }

  /**
   * Read, from the models shown now, what a move from the state the
   * project is at needs of it, before the move replaces them.
   */
  prepareMove(move: HistoryMove, live: LiveStoreOf): void {
    // Going to a step leaves the focus where it is, so it needs nothing read.
    if (move.direction === "go to") return;
    const from = this.current.currentState;
    if (from != null) this.comparer.prepare(from, move.state, live);
  }

  /**
   * Make a move undo, redo or going to a step found, and say where it puts
   * the focus, read from the models shown once the move is made. Going to
   * a step leaves the focus where it is. For undo and redo, one rule for
   * every kind of change:
   * - undo: the first unit the change was made on that exists after it,
   *   else where the focus was when the change was made;
   * - redo of the spec owner's change: where it moved the focus, else the
   *   first unit it was made on, else the focus stays;
   * - redo of an agent's change: the first unit it pointed to, else the focus stays.
   * A unit that does not exist after the move gives way to the one in its
   * place, else to its register, which stands in for it, as where the focus
   * was does. Null leaves the focus where it is. "First"
   * is in the order the page shows units once the move is made, the product
   * level and the modules as `rankOf` orders them.
   */
  commitMove(move: HistoryMove, live: LiveStoreOf, rankOf: ScopeRank): MovedFocus | null {
    const before = this.current.currentState;
    this.current = move.history;
    if (move.direction === "go to") return null;
    const { step } = move;
    const madeOn = () => (changesWholeProject(step.kind) ? [] : this.comparer.unitsChanged(step.before, step.after, rankOf));
    const exists = (place: FocusPlace) =>
      place.unitId == null || this.comparer.shownUnits(move.state, place.scopeId, place.register, live)?.includes(place.unitId) === true;
    let target: FocusPlace | null;
    let standsIn = false;
    if (move.direction === "undo") {
      const left = madeOn().find(exists);
      target = left ?? step.focus;
      standsIn = left == null;
    } else if (step.by.kind === "spec owner") {
      target = step.by.movedFocusTo ?? madeOn()[0] ?? null;
    } else {
      // The units an agent pointed to are those its change left, so the state it brings back shows each.
      const positionOf = (place: UnitPlace) => this.comparer.shownUnits(move.state, place.scopeId, place.register, live)!.indexOf(place.unitId);
      target = inPageOrder(step.by.pointed, rankOf, positionOf)[0] ?? null;
    }
    if (target == null) return null;
    if (target.unitId == null || exists(target)) return { place: target, standsIn };
    const shownBefore = before == null ? null : this.comparer.shownUnits(before, target.scopeId, target.register, live);
    if (this.comparer.shownUnits(move.state, target.scopeId, target.register, live) == null) return null;
    return { place: { ...target, unitId: unitInPlaceOf(target.unitId, shownBefore ?? [], (unitId) => exists({ ...target, unitId })) }, standsIn: true };
  }

  /** What going to `state`, a kept one, changes from the project now. */
  changesTo(state: Address): StateChanges {
    return this.comparer.changes(this.current.currentState!, state);
  }

  /**
   * What changed since the project was at `from`, a step or the start, null
   * for before any step was kept, that going to `state` changes too, as
   * undoing an earlier step takes back what came after it, and who changed
   * it; null for nothing. Throws when that step or that start is no longer
   * kept.
   */
  changedSince(from: StepListTarget | null, state: Address): { by: StepAuthor[]; changes: StateChanges } | null {
    const since = movedSince(this.current, from);
    if (since == null) return null;
    const changes = changesInBoth(this.changesTo(state), this.comparer.changes(since.state, this.current.currentState!));
    return changesNothing(changes) ? null : { by: since.by, changes };
  }

  /** Every kept step, newest first, with where each stands and what it changed, named as `now` names it, then the start. */
  listSteps(now: ModelNowOf): ListedSteps {
    if (this.current.currentState == null) return { steps: [], start: null };
    return listedSteps(this.current, (step) =>
      // A step whose states could not be compared when it was made is compared again.
      this.readable(step.before, step.after, () => this.comparer.described(step.before, step.after, step.change ?? this.comparer.stored(step.before, step.after), now)),
    );
  }

  /** How a kept state differs from the project now; null when its state cannot be read. */
  differenceFromNow(there: Address, now: ModelNowOf): StateDifference | null {
    const here = this.current.currentState;
    return here == null ? null : this.readable(here, there, () => this.comparer.difference(here, there, now));
  }

  /** What `read` reads of the states at `here` and `there`; null when either cannot be read. */
  private readable<Result>(here: Address, there: Address, read: () => Result): Result | null {
    try {
      return read();
    } catch (error) {
      console.error(`The states ${here} and ${there} of the project's history cannot be compared.`, error);
      return null;
    }
  }

  /** The kept step with this id; throws when there is none, such as one that gave way. */
  step(id: string) {
    return keptStep(this.current, id);
  }

  /** The restore points the keeping rule keeps now, newest first. */
  listRestorePoints(): ListedRestorePoint[] {
    return listedRestorePoints(this.current.restorePoints, new Date(), this.timeZone());
  }

  /** A restore point the keeping rule keeps now; throws when there is none, such as one deleted meanwhile. */
  restorePoint(id: string): RestorePoint {
    const point = keptRestorePoints(this.current.restorePoints, new Date(), this.timeZone()).find((entry) => entry.id === id);
    if (point == null) throw new UserFacingError("That restore point is no longer kept. Open the list again.");
    return point;
  }

  /** The state a preview shows; throws when the step or restore point is no longer kept. */
  previewState(target: PreviewTarget): Address {
    switch (target.kind) {
      case "step":
        return this.step(target.id).after;
      case "start":
        return startState(this.current, target.id);
      case "restore point":
        return this.restorePoint(target.id).state;
    }
  }

  makeRestorePoint(point: RestorePoint): void {
    this.current = withRestorePoint(this.current, point);
  }

  pinRestorePoint(id: string): void {
    this.restorePoint(id);
    this.current = withRestorePointPinned(this.current, id, true);
  }

  /** Unpinned, an automatic restore point is kept by the keeping rule again, which may let go of it at once. */
  unpinRestorePoint(id: string): void {
    this.restorePoint(id);
    this.current = withRestorePointPinned(this.current, id, false);
    this.applyKeepingRule();
  }

  deleteRestorePoint(id: string): void {
    this.restorePoint(id);
    this.current = withoutRestorePoints(this.current, new Set([id]));
    this.gaveWay = true;
  }
}
