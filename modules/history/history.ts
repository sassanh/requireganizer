import { UserFacingError } from "lib/errors";
import { InvalidJsonError, isRecord } from "lib/json";
import { type Address, isAddress } from "storage";

import { isTimeZone } from "./calendar";
import { parseStoredDifference, type StateDifference, type StoredDifference } from "./difference";
import { type FocusPlace, isFocusPlace, isUnitPlace, type UnitPlace } from "./focus";
import { AUTOMATIC_RESTORE_POINT_INTERVAL_MS, parseRestorePoint, type RestorePoint } from "./restorePoints";

/**
 * What a change to the project was, as its step names it. The first five
 * are made within a module; a section change is made to a section of the
 * project another module owns, which describes it; the rest are made on
 * the whole project.
 */
export type ChangeKind =
  | "edit"
  | "signature"
  | "thread message"
  | "thread resolution"
  | "write of items"
  | "restore"
  | "import"
  | "opening a changed project"
  | "module change";

const CHANGE_KINDS: readonly ChangeKind[] = [
  "edit",
  "signature",
  "thread message",
  "thread resolution",
  "write of items",
  "restore",
  "import",
  "opening a changed project",
  "module change",
];

const WHOLE_PROJECT_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
  "restore",
  "import",
  "opening a changed project",
  "module change",
]);

/** Whether a change of this kind is made on the whole project or a section of it rather than on its items, coverages and impacts. */
export function changesWholeProject(kind: ChangeKind): boolean {
  return WHOLE_PROJECT_KINDS.has(kind);
}

/**
 * Who made a change, with where it sent the spec owner: the spec owner,
 * with where the change moved their focus, or null when it did not move
 * it; or an agent, by its id, with every unit it pointed the spec owner
 * to, none when it pointed to nothing.
 */
export type StepAuthor =
  | { kind: "spec owner"; movedFocusTo: FocusPlace | null }
  | { kind: "agent"; agentId: string; pointed: readonly UnitPlace[] };

/**
 * One change to the project: the states before and after it, who made it,
 * where the spec owner's focus was when it was made, and where it sits in
 * the undo tree. A change made after an undo, or after going to a step, is
 * a new child of the step the project is at, so the branch it left stays.
 */
export interface HistoryStep {
  id: string;
  /** Counts up across the project's history, so the newest step has the highest, and a child is newer than its parent. */
  sequence: number;
  /** The step the project was at when this one was made; null for none, or once that step gave way. */
  parent: string | null;
  /** The child toward the step after this one the project was most recently at, which redo follows; null while none is known. */
  redoChild: string | null;
  before: Address;
  after: Address;
  at: string;
  kind: ChangeKind;
  /** What the change was, in the words of the module that owns what it changed; null for a change the kind names alone. */
  description: string | null;
  by: StepAuthor;
  /** Where the spec owner's focus was when the change was made; null when no page had reported it. */
  focus: FocusPlace | null;
  /**
   * What the step added, changed or removed, worked out once, as it is
   * recorded: its states never change. Null when they could not be compared then.
   */
  change: StoredDifference | null;
}

/** What a project keeps of its past: its undo tree, the state it is at, and its restore points. */
export interface ProjectHistory {
  /** Oldest first. */
  steps: HistoryStep[];
  /** The step the project is at; null when it is at the state before every kept step. */
  current: string | null;
  /** The first step toward the step the project was most recently at, which redo follows from the start; null while none is known. */
  redoFromStart: string | null;
  /**
   * The state the project is at: set by every change, undo, redo, going
   * to a step and opening, so it is the state shown even where a step's `before` differs
   * from its parent's `after`. Null before the project was first opened.
   */
  currentState: Address | null;
  /** Oldest first. */
  restorePoints: RestorePoint[];
  /** When the newest restore point was made, whether or not it is still kept; null while none was. */
  newestRestorePointAt: string | null;
  /** The IANA time zone the keeping rule reads calendar periods in; null until a page reported one. */
  timeZone: string | null;
}

/** The newest steps kept; older ones give way as a step is recorded, but none while a question about a move in the history is open. */
export const KEPT_STEPS = 200;

export const EMPTY_HISTORY: ProjectHistory = {
  steps: [],
  current: null,
  redoFromStart: null,
  currentState: null,
  restorePoints: [],
  newestRestorePointAt: null,
  timeZone: null,
};

/**
 * The states undo, redo and going to a step reach: a session holds
 * their pieces in memory, so these moves are synchronous.
 */
export function heldStates(history: ProjectHistory): Address[] {
  return [
    ...history.steps.flatMap(({ before, after }) => [before, after]),
    ...(history.currentState == null ? [] : [history.currentState]),
  ];
}

/** Every state the history keeps: the held ones and its restore points'. */
export function historyRoots(history: ProjectHistory): Address[] {
  return [...heldStates(history), ...history.restorePoints.map(({ state }) => state)];
}

/** Whether a change made now is preceded by an automatic restore point: none was made in the hour before it. */
export function automaticRestorePointDue(history: ProjectHistory, now: Date): boolean {
  return (
    history.newestRestorePointAt == null ||
    now.getTime() - Date.parse(history.newestRestorePointAt) >= AUTOMATIC_RESTORE_POINT_INTERVAL_MS
  );
}

export function withRestorePoint(history: ProjectHistory, point: RestorePoint): ProjectHistory {
  return { ...history, restorePoints: [...history.restorePoints, point], newestRestorePointAt: point.at };
}

/** The history without the named restore points; the same history when it has none of them. */
export function withoutRestorePoints(history: ProjectHistory, ids: ReadonlySet<string>): ProjectHistory {
  if (!history.restorePoints.some(({ id }) => ids.has(id))) return history;
  return { ...history, restorePoints: history.restorePoints.filter(({ id }) => !ids.has(id)) };
}

export function withRestorePointPinned(history: ProjectHistory, id: string, pinned: boolean): ProjectHistory {
  return {
    ...history,
    restorePoints: history.restorePoints.map((point) => (point.id === id ? { ...point, pinned } : point)),
  };
}

function stepNamed(history: ProjectHistory, id: string | null): HistoryStep | null {
  return id == null ? null : (history.steps.find((step) => step.id === id) ?? null);
}

/** Keep the newest steps; a step whose parent or redo child gave way names none. */
export function pruned(history: ProjectHistory): ProjectHistory {
  if (history.steps.length <= KEPT_STEPS) return history;
  const kept = history.steps.slice(-KEPT_STEPS);
  const keptIds = new Set(kept.map(({ id }) => id));
  const keep = (id: string | null): string | null => (id != null && keptIds.has(id) ? id : null);
  const current = stepNamed(history, history.current);
  // A current step that gives way leaves the project at the start, from
  // where redo goes on as it went on from that step.
  const currentGone = current != null && !keptIds.has(current.id);
  return {
    ...history,
    // A step whose links all stay is kept as it is, so a store that writes
    // only what changed does not write every kept step again.
    steps: kept.map((step) => {
      const parent = keep(step.parent);
      const redoChild = keep(step.redoChild);
      return parent === step.parent && redoChild === step.redoChild ? step : { ...step, parent, redoChild };
    }),
    current: keep(history.current),
    redoFromStart: keep(currentGone ? current.redoChild : history.redoFromStart),
  };
}

/** The history with a new step made at the current one, which it becomes. */
export function withStep(
  history: ProjectHistory,
  step: Omit<HistoryStep, "parent" | "redoChild">,
): ProjectHistory {
  return {
    ...history,
    steps: [...history.steps, { ...step, parent: history.current, redoChild: null }],
    current: step.id,
    currentState: step.after,
  };
}

/**
 * Where undo, redo or going to a step moves: for undo and redo, the step it
 * takes back or makes again; the history after it, and the state it brings
 * back. None of them records a step.
 */
export type HistoryMove = { history: ProjectHistory; state: Address } & (
  | { direction: "undo" | "redo"; step: HistoryStep }
  | { direction: "go to" }
);

/**
 * A state the list of steps goes to: after a kept step, or at the start,
 * before the oldest kept step, which `id` names, so the start it names is
 * no longer kept once that step gives way.
 */
export type StepListTarget = { kind: "step"; id: string } | { kind: "start"; id: string };

/**
 * A state the history keeps shown in place of the project: undo or redo, of
 * the step named, or of the one next for null; a state the list of steps
 * goes to; or a restore point restored.
 */
export type HistoryAction =
  | { kind: "undo"; step: string | null }
  | { kind: "redo"; step: string | null }
  | { kind: "go to"; target: StepListTarget }
  | { kind: "restore"; restorePointId: string };

/**
 * A move in the history as the spec owner is asked about it: the id of the
 * question, which stays open until they answer it or their connection ends;
 * the step undo takes back or redo makes again, null for a move whose target
 * names where it goes; and where the project was when they were asked, null
 * while no step was kept. No step gives way while the question is open, so
 * both steps, the start and who made each step since stay as they were then.
 */
export interface AskedMove {
  question: string;
  step: string | null;
  from: StepListTarget | null;
}

/** Where the project is in the list of steps: at a step, or else at the start; null while no step is kept. */
export function currentTarget({ current, steps }: ProjectHistory): StepListTarget | null {
  if (current != null) return { kind: "step", id: current };
  const oldest = steps[0];
  return oldest == null ? null : { kind: "start", id: oldest.id };
}

/** The steps that lead from the start to a step, itself included; none for the start. */
function pathTo(history: ProjectHistory, id: string | null): HistoryStep[] {
  const byId = new Map(history.steps.map((step) => [step.id, step]));
  const path: HistoryStep[] = [];
  for (let step = id == null ? undefined : byId.get(id); step != null; step = step.parent == null ? undefined : byId.get(step.parent)) path.unshift(step);
  return path;
}

/**
 * The history once the project was at a step: each step before it, and the
 * start, lead redo toward it, as the steps after them the project was most
 * recently at. The same history for none. A step that led there already is
 * kept as it is.
 */
function withVisited(history: ProjectHistory, id: string | null): ProjectHistory {
  const path = pathTo(history, id);
  if (path.length === 0) return history;
  const redoChildren = new Map(path.slice(1).map((step) => [step.parent!, step.id]));
  return {
    ...history,
    steps: history.steps.map((step) => {
      const redoChild = redoChildren.get(step.id) ?? step.redoChild;
      return redoChild === step.redoChild ? step : { ...step, redoChild };
    }),
    redoFromStart: path[0]!.id,
  };
}

/**
 * The history once the project moves to `state`, at the step `at`, or at the
 * start for null. Redo then leads from each step before it toward it, and
 * from it toward where the project was before the move.
 */
function movedTo(history: ProjectHistory, at: string | null, state: Address): ProjectHistory {
  return { ...withVisited(withVisited(history, history.current), at), current: at, currentState: state };
}

/** Undo a step: back to its `before`, at its parent, wherever the project is. The step is the current one, or the one `id` names; throws when that is no longer kept. Null with nothing to undo. */
export function undoMove(history: ProjectHistory, id: string | null = null): HistoryMove | null {
  const step = id == null ? stepNamed(history, history.current) : keptStep(history, id);
  return step == null ? null : { direction: "undo", step, history: movedTo(history, step.parent, step.before), state: step.before };
}

/**
 * Go to a kept step, on any branch, to its `after`, at it; or to the start,
 * before the oldest kept step, at none. Throws when that state is no longer
 * kept.
 */
export function goToMove(history: ProjectHistory, target: StepListTarget): HistoryMove {
  if (target.kind === "start") {
    const state = startState(history, target.id);
    return { direction: "go to", history: movedTo(history, null, state), state };
  }
  const step = keptStep(history, target.id);
  return { direction: "go to", history: movedTo(history, step.id, step.after), state: step.after };
}

/** The state before the oldest kept step, while `oldestStep` names it; throws once that step gave way. */
export function startState(history: ProjectHistory, oldestStep: string): Address {
  const oldest = history.steps[0];
  if (oldest?.id !== oldestStep) throw new UserFacingError("That earlier state is no longer kept. Open the history again.");
  return oldest.before;
}

/** The step redo would bring back: the child of the current step, or of the start, toward where the project was most recently. */
function redoTarget(history: ProjectHistory): HistoryStep | null {
  const from = history.current == null ? history.redoFromStart : stepNamed(history, history.current)?.redoChild;
  const step = stepNamed(history, from ?? null);
  return step != null && step.parent === history.current ? step : null;
}

/** Redo a step: to its `after`, at it, wherever the project is. The step is the one after the current one the project was most recently at, or the one `id` names; throws when that is no longer kept. Null with nothing to redo. */
export function redoMove(history: ProjectHistory, id: string | null = null): HistoryMove | null {
  const step = id == null ? redoTarget(history) : keptStep(history, id);
  return step == null ? null : { direction: "redo", step, history: movedTo(history, step.id, step.after), state: step.after };
}

/**
 * What the project was at `from`, a step or the start, null for before any
 * step was kept, and who changed it since: who made each step that led it
 * on, and the spec owner for moving back from that step. Null while it is
 * there still. Throws when that step or that start is no longer kept, as
 * when the connection they were asked through ended meanwhile.
 */
export function movedSince(history: ProjectHistory, from: StepListTarget | null): { state: Address; by: StepAuthor[] } | null {
  if (from?.kind === "start") startState(history, from.id);
  const step = from?.kind === "step" ? from.id : null;
  if (history.current === step) return null;
  const now = pathTo(history, history.current);
  const then = pathTo(history, step);
  const state = step == null ? now[0]!.before : keptStep(history, step).after;
  const without = (steps: readonly HistoryStep[], others: readonly HistoryStep[]) => steps.filter(({ id }) => !others.some((other) => other.id === id));
  const movedBack = without(then, now).length > 0;
  return { state, by: [...(movedBack ? [{ kind: "spec owner", movedFocusTo: null } as const] : []), ...without(now, then).map(({ by }) => by)] };
}

/** What the interface shows of where the project is in its history. */
export interface HistoryPosition {
  canUndo: boolean;
  canRedo: boolean;
  /** Changes whenever the listed steps do. */
  currentStep: string | null;
  /** The restore points kept, by id; changes whenever one is made or let go of. */
  restorePoints: string;
}

export function historyPosition(history: ProjectHistory): HistoryPosition {
  return {
    canUndo: history.current != null,
    canRedo: redoTarget(history) != null,
    currentStep: history.current,
    restorePoints: history.restorePoints.map(({ id }) => id).join(" "),
  };
}

/**
 * Where a step stands: the current one, one redo brings back (oldest
 * first), one before the current step, or one on another branch, which
 * only going to it reaches.
 */
export type StepPlace = "current" | "done" | "undone" | "other branch";

export interface ListedStep {
  id: string;
  at: string;
  kind: ChangeKind;
  description: string | null;
  /** The spec owner, or an agent by its id. */
  by: { kind: "spec owner" } | { kind: "agent"; agentId: string };
  place: StepPlace;
  /** What the step added, changed or removed; null when its states cannot be read. */
  change: StateDifference | null;
}

/** The list of steps: every kept step, and after them the start, how the project was before the oldest of them. */
export interface ListedSteps {
  /** Newest first. */
  steps: ListedStep[];
  /** The oldest kept step's id, naming the start, and whether the project is there; null while no step is kept. */
  start: { id: string; current: boolean } | null;
}

/** Every kept step, newest first, with where it stands and what it changed, then the start. */
export function listedSteps(history: ProjectHistory, changeOf: (step: HistoryStep) => StateDifference | null): ListedSteps {
  const places = new Map<string, StepPlace>();
  for (let step = stepNamed(history, history.current); step != null; step = stepNamed(history, step.parent)) {
    places.set(step.id, step.id === history.current ? "current" : "done");
  }
  for (let step = redoTarget(history); step != null; step = redoTarget({ ...history, current: step.id })) places.set(step.id, "undone");
  const oldest = history.steps[0];
  return {
    steps: [...history.steps]
      .reverse()
      .map((step) => ({
        id: step.id,
        at: step.at,
        kind: step.kind,
        description: step.description,
        by: step.by.kind === "agent" ? { kind: "agent" as const, agentId: step.by.agentId } : { kind: "spec owner" as const },
        place: places.get(step.id) ?? "other branch",
        change: changeOf(step),
      })),
    start: oldest == null ? null : { id: oldest.id, current: history.current == null },
  };
}

/** The kept step with this id; throws when there is none, such as one that gave way. */
export function keptStep(history: ProjectHistory, id: string): HistoryStep {
  const step = stepNamed(history, id);
  if (step == null) throw new UserFacingError("That step is no longer kept. Open the history again.");
  return step;
}

function isStepId(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isFocusPlaceOrNull(value: unknown): value is FocusPlace | null {
  return value === null || isFocusPlace(value);
}

/** Who made a step, as stored. */
function parseStepAuthor(value: unknown): StepAuthor | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case "spec owner":
      return Object.keys(value).length === 2 && isFocusPlaceOrNull(value.movedFocusTo) ? { kind: "spec owner", movedFocusTo: value.movedFocusTo } : null;
    case "agent":
      return Object.keys(value).length === 3 && typeof value.agentId === "string" && Array.isArray(value.pointed) && value.pointed.every(isUnitPlace)
        ? { kind: "agent", agentId: value.agentId, pointed: value.pointed }
        : null;
    default:
      return null;
  }
}

/** A step's kind and description, as stored. */
function parseStepKind(value: Record<string, unknown>): { kind: ChangeKind; description: string | null } | null {
  if (!CHANGE_KINDS.includes(value.kind as ChangeKind)) return null;
  const description = value.description ?? null;
  return description === null || typeof description === "string" ? { kind: value.kind as ChangeKind, description } : null;
}

function parseStep(value: unknown, index: number): HistoryStep {
  const label = `Step ${index + 1}`;
  const kind = isRecord(value) ? parseStepKind(value) : null;
  const by = isRecord(value) ? parseStepAuthor(value.by) : null;
  if (
    !isRecord(value) ||
    kind == null ||
    by == null ||
    typeof value.id !== "string" ||
    typeof value.sequence !== "number" ||
    !isStepId(value.parent) ||
    !isStepId(value.redoChild) ||
    !isAddress(value.before) ||
    !isAddress(value.after) ||
    typeof value.at !== "string" ||
    !isFocusPlaceOrNull(value.focus) ||
    !Object.hasOwn(value, "change")
  ) {
    throw new InvalidJsonError(`${label} of the history is not one Requireganizer records.`);
  }
  return {
    id: value.id,
    sequence: value.sequence,
    parent: value.parent,
    redoChild: value.redoChild,
    before: value.before,
    after: value.after,
    at: value.at,
    ...kind,
    by,
    focus: value.focus,
    change: value.change === null ? null : parseStoredDifference(value.change, `${label} change`),
  };
}

/**
 * The history as stored, read into a tree whose links all hold: steps
 * oldest first, every parent an older kept step, every redo child a child
 * of its step, and the current step and the start's redo kept ones. Its
 * restore points each have their own id.
 */
export function parseHistory(value: unknown): ProjectHistory {
  if (!isRecord(value) || !Array.isArray(value.steps)) throw new InvalidJsonError("The history must list its steps.");
  if (!Array.isArray(value.restorePoints)) throw new InvalidJsonError("The history must list its restore points.");
  const { currentState } = value;
  if (!(currentState === null || isAddress(currentState))) throw new InvalidJsonError("The history's currentState must be an address or null.");
  const steps = value.steps.map(parseStep);
  const byId = new Map(steps.map((step) => [step.id, step]));
  if (byId.size !== steps.length) throw new InvalidJsonError("Two steps of the history have one id.");
  steps.forEach((step, index) => {
    const parent = step.parent == null ? null : byId.get(step.parent);
    const redoChild = step.redoChild == null ? null : byId.get(step.redoChild);
    if (
      (index > 0 && steps[index - 1]!.sequence >= step.sequence) ||
      parent === undefined ||
      (parent != null && parent.sequence >= step.sequence) ||
      redoChild === undefined ||
      (redoChild != null && redoChild.parent !== step.id)
    ) {
      throw new InvalidJsonError(`Step ${index + 1} of the history is not linked as Requireganizer links steps.`);
    }
  });
  const pointer = (key: "current" | "redoFromStart"): string | null => {
    const entry = value[key];
    if (entry === null) return null;
    if (typeof entry !== "string" || !byId.has(entry)) {
      throw new InvalidJsonError(`The history's ${key} must name a kept step or be null.`);
    }
    return entry;
  };
  const redoFromStart = pointer("redoFromStart");
  if (redoFromStart != null && byId.get(redoFromStart)!.parent != null) {
    throw new InvalidJsonError("The history's redoFromStart must name a step made at the start.");
  }
  const restorePoints = value.restorePoints.map(parseRestorePoint);
  if (new Set(restorePoints.map(({ id }) => id)).size !== restorePoints.length) {
    throw new InvalidJsonError("Two restore points of the history have one id.");
  }
  const { newestRestorePointAt, timeZone } = value;
  if (
    !(newestRestorePointAt === null || (typeof newestRestorePointAt === "string" && !Number.isNaN(Date.parse(newestRestorePointAt))))
  ) {
    throw new InvalidJsonError("The history's newestRestorePointAt must be a time or null.");
  }
  if (!(timeZone === null || (typeof timeZone === "string" && isTimeZone(timeZone)))) {
    throw new InvalidJsonError("The history's timeZone must be a time zone or null.");
  }
  return {
    steps,
    current: pointer("current"),
    redoFromStart,
    currentState,
    restorePoints,
    newestRestorePointAt,
    timeZone,
  };
}
