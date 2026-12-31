import { getSnapshot, onSnapshot } from "mobx-state-tree";

import { exportedAgents } from "agents/record";
import { exportedCascades, type PointedPlace } from "cascades";
import { exportedDelegation } from "delegation/record";
import {
  type AskedMove,
  type ChangeKind,
  changesWholeProject,
  EMPTY_HISTORY,
  type FocusPlace,
  type HistoryAction,
  HistoryKeeper,
  isFocusPlace,
  type HistoryMove,
  type HistoryPosition,
  isTimeZone,
  type ListedRestorePoint,
  type ListedSteps,
  type LiveStoreOf,
  type ModelNowOf,
  type MovedFocus,
  type ScopeRank,
  scopeRankOf,
  parseHistory,
  type PreviewTarget,
  type ProjectHistory,
  type StateChanges,
  type StateDifference,
  type StepAuthor,
  type StepListTarget,
} from "history";
import { getUserFacingErrorMessage, UserFacingError } from "lib/errors";
import { InvalidJsonError, parseJson } from "lib/json";
import { type DeleteOptions, hasProjectName, ProjectOpenError, type ProjectIdentity } from "lib/projectStorage";
import {
  blankProjectState,
  createProjectStore,
  listedModules,
  scopeIdsInPageOrder,
  parseModuleArrangement,
  type ProjectStore,
  takeState,
  type ThreadRulesOf,
} from "modules";
import { importedProject, ProjectList } from "projects";
import {
  type Address,
  addressOfBytes,
  type AuthorityClaim,
  type BesideByImport,
  type BesideProject,
  type BesideProjectKey,
  type ProjectAuthority,
  buildExport,
  childrenOf,
  type ExportOptions,
  type FileBytes,
  filesOf,
  importIdOf,
  importKey,
  invalidProjectProblem,
  isAddress,
  moduleContentOf,
  NOTHING_BESIDE,
  NOTHING_WRITTEN,
  type Opening,
  openingOf,
  type OutsideChange,
  parseProject,
  readExport,
  type ReadExport,
  sharedWith,
  threadsOf,
  type PieceLevel,
  PieceStore,
  type ProjectRecord,
  type ProjectState,
  type RecordedWrites,
  recordedWrites,
  recordsOfWrite,
  type StoredProject,
  storedProjectChange,
} from "storage";
import type { LoadedProject, PersistenceAdapter, PiecesReadAtOnce } from "storage/persistence";
import { newId } from "utilities";
import { type ItemHistory, recordCompletions } from "workflow";


/**
 * Streaming mutates the store every ~80ms; a storage whose writes are slow or
 * asynchronous, such as files or the browser's, gets them coalesced behind
 * this delay. One that writes at once gets each change as it ends.
 */
export const PROJECT_SAVE_DEBOUNCE_MS = 800;

/** How long a file no state names is kept after it was written, for the message that is to name it. */
const UNNAMED_FILE_KEPT_MS = 24 * 60 * 60 * 1000;

/** How many pieces a walk reads at once: each may be a whole long thread, and a host may have little memory for many together. */
const PIECES_READ_AT_ONCE = 8;

export type ProjectSessionStatus = "idle" | "loading" | "failed" | "elsewhere" | "ready";

/** The project store a session holds, its own or, until a project is ready, a blank project's or the last project's. */
export interface HeldProject {
  store: ProjectStore;
}

/**
 * The session's observable state. The status and the fields it allows move
 * together: an idle session has no project, a loading session has a named
 * project but no project store yet, a failed session names the project it
 * could not load and why, a session whose project another tab holds names
 * it, and a ready session has the project's store to render, and where the
 * project is in its history. A ready project whose stored project changed
 * outside the session names that change until the spec owner chooses which
 * of the two to keep. Every one has a store, which until a project is ready
 * is a blank project's or the last project's. What a page shows of it, a
 * module or the product level, is the page's own: the session keeps none.
 */
export type ProjectSessionSnapshot = HeldProject & (
    | {
        status: "idle";
        activeProject: null;
        persistenceError: null;
        outsideChange: null;
      }
    | {
        status: "loading" | "elsewhere";
        activeProject: ProjectIdentity;
        persistenceError: null;
        outsideChange: null;
      }
    | {
        status: "failed";
        activeProject: ProjectIdentity;
        persistenceError: string;
        outsideChange: null;
      }
    | {
        status: "ready";
        activeProject: ProjectIdentity;
        persistenceError: string | null;
        outsideChange: OutsideChange | null;
        history: HistoryPosition;
      }
  );

/** The stored project as the session reads it: a readable one comes with its state. */
type ReadStoredProject =
  | Exclude<StoredProject, { kind: "readable" }>
  | (Extract<StoredProject, { kind: "readable" }> & { state: ProjectState });

/** A project store of `state`, its modules in `arrangement`. */
function heldProject(state: ProjectState, arrangement: readonly string[], threadRules: ThreadRulesOf | null = null): HeldProject {
  return { store: createProjectStore(state, arrangement, { threadRules }) };
}

interface PendingOverviewSeed {
  projectId: string;
  seed: string;
}

/** What failed: a project write. */
type PersistenceNoticeSource = "write";

/**
 * Messages for the persistence banner, at most one per source. A success
 * clears only its own source's message, so one failure never hides another.
 */
type PersistenceNotices = Partial<Record<PersistenceNoticeSource, string>>;

/** The order the banner shows its messages in: unsaved work first. */
const NOTICE_ORDER: readonly PersistenceNoticeSource[] = ["write"];

function shownNotice(notices: PersistenceNotices): string | null {
  const messages = NOTICE_ORDER.flatMap((source) => notices[source] ?? []);
  return messages.length === 0 ? null : messages.join(" ");
}

type IdleSessionState = HeldProject & {
  status: "idle";
};

type LoadingProjectSessionState = HeldProject & {
  status: "loading-project";
  project: ProjectIdentity;
};

/** The project's load failed; it stays named so the page can offer a retry. */
type FailedProjectSessionState = HeldProject & {
  status: "load-failed";
  project: ProjectIdentity;
  message: string;
};

/** Another session, such as another browser tab, is the project's authority; this one offers to take it over. */
type HeldElsewhereSessionState = HeldProject & {
  status: "held-elsewhere";
  project: ProjectIdentity;
};

type ReadySessionState = HeldProject & {
  status: "ready";
  project: ProjectIdentity;
  persistenceNotices: PersistenceNotices;
};

/** The store of a state, which a session keeps holding as its status moves on. */
function heldOf({ store }: HeldProject): HeldProject {
  return { store };
}

type SessionState =
  | IdleSessionState
  | LoadingProjectSessionState
  | FailedProjectSessionState
  | HeldElsewhereSessionState
  | ReadySessionState;

function projectSaveErrorMessage(storage: string): string {
  return `Changes could not be saved in ${storage}. Export the project to avoid losing work.`;
}
const PROJECT_LOAD_ERROR_MESSAGE = "The project could not be loaded.";

/**
 * A state with its modules in the order the spec owner arranged them, as an
 * export holds them, so that importing it brings the arrangement back.
 * Archived modules follow the others.
 */
function arrangedState(state: ProjectState, arrangement: readonly string[]): ProjectState {
  const listed = listedModules({ modules: state.modules, arrangement });
  return { ...state, modules: [...listed, ...state.modules.filter((module) => !listed.includes(module))] };
}

/** The project an exported file holds, as an import in place of the open project shows it: its state the first of an import of its own, with what the file holds beside it. */
function importedInPlace(text: string, fileName: string): ReadExport {
  const { state, beside } = importedProject(text, fileName);
  return { state: { importId: newId(), ...state }, beside };
}

function snapshotOf(
  state: SessionState,
  outsideChange: OutsideChange | null,
  history: HistoryPosition,
): ProjectSessionSnapshot {
  const held = heldOf(state);
  switch (state.status) {
    case "idle":
      return { ...held, status: "idle", activeProject: null, persistenceError: null, outsideChange: null };
    case "loading-project":
    case "held-elsewhere":
      return { ...held, status: state.status === "loading-project" ? "loading" : "elsewhere", activeProject: state.project, persistenceError: null, outsideChange: null };
    case "load-failed":
      return { ...held, status: "failed", activeProject: state.project, persistenceError: state.message, outsideChange: null };
    case "ready":
      return {
        ...held,
        status: "ready",
        activeProject: state.project,
        persistenceError: shownNotice(state.persistenceNotices),
        outsideChange,
        history,
      };
  }
}

/**
 * What the last write issued held, so an unchanged project is not written
 * again. Every change to the history replaces one of its fields, so they say
 * whether it changed.
 */
interface IssuedWrite {
  address: Address;
  history: ProjectHistory;
  beside: KeptBeside;
  otherImports: BesideByImport;
  arrangement: readonly string[];
  name: string;
}

function issuedWriteOf(
  address: Address,
  history: ProjectHistory,
  beside: KeptBeside,
  otherImports: BesideByImport,
  arrangement: readonly string[],
  project: ProjectIdentity,
): IssuedWrite {
  return { address, history, beside, otherImports, arrangement, name: project.name };
}

function sameIssuedWrite(left: IssuedWrite | null, right: IssuedWrite): boolean {
  if (
    left == null ||
    left.address !== right.address ||
    left.name !== right.name ||
    left.beside !== right.beside ||
    left.otherImports !== right.otherImports ||
    left.arrangement !== right.arrangement
  )
    return false;
  return (Object.keys(right.history) as (keyof ProjectHistory)[]).every((key) => left.history[key] === right.history[key]);
}

/**
 * What modules keep beside the open project through the session, each
 * under its own key. The Modules module's arrangement is the project
 * store's, written beside the project from there.
 */
type KeptBeside = Omit<BesideProject, "modules">;
type KeptBesideKey = Exclude<BesideProjectKey, "modules">;

/** The project's history as its record keeps it; null, so the history starts again, when there is none or it cannot be read. */
function historyOf(record: ProjectRecord | null): ProjectHistory | null {
  if (record?.history == null) return null;
  try {
    return parseHistory(record.history);
  } catch (error) {
    console.error("The project's history could not be read; it starts again.", error);
    return null;
  }
}

/** Who makes a change: the spec owner, or an agent by its id. */
export type ChangeAuthor = "spec owner" | { agentId: string };

/** What an agent pointed the spec owner to within the change running. */
interface Pointed {
  places: PointedPlace[];
}

/** The pieces storage keeps for restore points, the keys of the imports their states came from, and the states both were found from. */
interface RestorePointPieces {
  states: ReadonlySet<Address>;
  pieces: ReadonlySet<Address>;
  /** The files the pieces name. */
  files: ReadonlySet<Address>;
  imports: ReadonlySet<string>;
}

/** What a check read of the project as it was before it shows another state. */
interface CheckedState {
  /** What refuses that state, read once the project shows it and before anything observing the project sees it; null for nothing. What it gives words the refusal, once the project is as it was again. */
  look: () => (() => Error) | null;
  /** Carries out what goes with keeping that state, such as stopping agents, once nothing refuses it and still before anything observing the project sees it; when this throws, the state is not kept. */
  kept: () => void;
}

/** Lets another module refuse `after`, another state the project is about to show; called while the project is as it was. */
export type StateCheck = (after: ProjectState) => CheckedState;

/**
 * A project's authority-side session: the live project store, the history
 * of changes and the pieces of its states, and the pending project write.
 * Framework-free so a later phase can host the same orchestration in a
 * local Node process or a Durable Object. Subscribers observe changes to
 * the session (store, project, persistence error), not every store
 * mutation.
 */
export class ProjectSession {
  readonly persistence: PersistenceAdapter;
  private readonly listeners = new Set<() => void>();

  private state: SessionState;
  private snapshot: ProjectSessionSnapshot;
  private pendingOverviewSeed: PendingOverviewSeed | null = null;
  /** The project load in flight, which a repeated selection of it waits for. */
  private projectLoad: Promise<void> = Promise.resolve();

  /**
   * Every operation that replaces what an async load or write would land on
   * starts a new generation: opening or leaving a project, switching, adding
   * or reloading a module, and dispose. Async work captures the generation
   * it started under and drops its result once that moved on.
   */
  private operationGeneration = 0;
  /**
   * The persistence banner reflects the newest project write: an earlier
   * write that settles after a later one never sets or clears it.
   */
  private projectWriteSequence = 0;
  /** The newest write issued, settled either way; giving the project up waits for it. */
  private lastWrite: Promise<void> = Promise.resolve();
  private issued: IssuedWrite | null = null;

  /**
   * The pieces of the open project's held states, and of restore points
   * until storage has them or one is restored.
   */
  private pieces = new PieceStore();
  /** The pieces storage holds for the open project, as far as this session knows. */
  private storedPieces = new Set<Address>();
  /** How many writes issued and not settled hold each piece; its bytes stay held until none does. */
  private readonly piecesWriting = new Map<Address, number>();
  /** The last clean-up's finding of what restore points keep, so the next one reads only new restore points' pieces. */
  private restorePointPieces: RestorePointPieces | null = null;
  private keeper = new HistoryKeeper(this.pieces);
  /** The project storage last held for certain, and the one being written while a write is under way, as the record names them. */
  private written: RecordedWrites = NOTHING_WRITTEN;
  /** Steps or restore points gave way since storage was last cleaned up. */
  private cleanUpDue = false;
  /** The files the project named when its files were last cleaned up; null before that. */
  private namedFiles: ReadonlySet<Address> | null = null;
  /** The time zone the page last reported, which the history of every project opened takes. */
  private reportedTimeZone: string | null = null;
  /** A change is running in the gate; writes it asks for wait until its step is recorded. */
  private changing = false;
  private writeAfterChange = false;
  /** A write waits for what runs now to end, for a storage that writes at once. */
  private writeQueued = false;
  /** Where the spec owner's focus is, as their page last reported it; null until it did. */
  private focus: FocusPlace | null = null;
  /** What the coding agent named for the spec owner's attention in the change running. */
  private pointed: Pointed | null = null;
  /** What a change within the one running says it was, for a step its outer change does not describe. */
  private innerDescription: string | null = null;
  /** What modules keep beside the open project, each under its own key; undone and redone only with an import in place of the project. */
  private beside: KeptBeside = NOTHING_BESIDE;
  /** What modules keep beside the open project for each import in place of it but the one its state came from. */
  private otherImports: BesideByImport = {};
  /** What another module decides of the threads of every project store the session makes, in place of parts of the stage rule. */
  private threadRules: ThreadRulesOf | null = null;

  /** Stops following the open project; null while it is not followed. */
  private stopFollowing: (() => void) | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** How the stored project differs from the one the session holds. */
  private outsideChange: OutsideChange | null = null;
  /** Stops hearing of projects other sessions delete. */
  private stopWatchingDeletions: (() => void) | null = null;
  private readonly projectList: ProjectList;
  /** A project write was held back while an outside change stood. */
  private writeHeldBack = false;

  private readonly authority: ProjectAuthority | null;
  private claim: { projectId: string; held: AuthorityClaim } | null = null;
  /** The claim being made; the next one waits for it, so a session never stands in its own way. */
  private claiming: Promise<void> = Promise.resolve();

  /**
   * `authority` decides which of several sessions sharing a storage writes a
   * project, for a storage that has several.
   */
  constructor(persistence: PersistenceAdapter, options: { authority?: ProjectAuthority } = {}) {
    this.persistence = persistence;
    this.authority = options.authority ?? null;
    this.projectList = new ProjectList(persistence, this.authority, {
      open: () => {
        const state = this.state;
        if (!("project" in state) || state.status === "held-elsewhere") return null;
        return { project: state.project, ready: state.status === "ready" };
      },
      close: () => {
        this.flushPendingWrites();
        this.closeProject({ write: true });
      },
      rename: (name) => this.renameProject(name),
      timeZone: () => this.reportedTimeZone,
    });
    this.state = { status: "idle", ...heldProject(blankProjectState(), []) };
    this.snapshot = snapshotOf(this.state, this.outsideChange, this.keeper.position);
  }

  // Public operations are arrow properties: React context passes them to
  // consumers as bare callbacks, where prototype methods would lose `this`.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ProjectSessionSnapshot => this.snapshot;

  private beginOperation(): number {
    this.operationGeneration += 1;
    return this.operationGeneration;
  }

  private isOperationCurrent(generation: number): boolean {
    return generation === this.operationGeneration;
  }

  private publish(): void {
    this.snapshot = snapshotOf(this.state, this.outsideChange, this.keeper.position);
    this.listeners.forEach((listener) => listener());
  }

  /** The state an operation may change, or null while one is refused. */
  private readyState(): ReadySessionState | null {
    return this.state.status === "ready" ? this.state : null;
  }

  /** Set or, with null, clear one source's message. */
  private setPersistenceNotice(source: PersistenceNoticeSource, message: string | null): void {
    const state = this.readyState();
    if (state == null) return;
    if ((state.persistenceNotices[source] ?? null) === message) return;
    const notices = { ...state.persistenceNotices };
    if (message == null) delete notices[source];
    else notices[source] = message;
    this.state = { ...state, persistenceNotices: notices };
    this.publish();
  }

  /** The address of the open project's state now, its pieces held. */
  private addressOf(state: ReadySessionState): Address {
    return this.pieces.addressOf(state.store.state);
  }

  /**
   * The open project, while it may change: refused while the project is not
   * open here, and while an outside change waits for the spec owner's
   * choice, since either project may be the one kept. Changes, undo and redo
   * are all refused by this one rule.
   */
  private changeableState(): ReadySessionState {
    const state = this.readyState();
    if (state == null) {
      throw new UserFacingError(
        this.state.status === "held-elsewhere"
          ? "This project is open in another tab."
          : "The project is not open yet. Try again in a moment.",
      );
    }
    if (this.outsideChange != null) {
      throw new UserFacingError(
        `The project in ${this.persistence.traits.name} changed outside Requireganizer. Nothing changes until the spec owner chooses in Requireganizer which project to keep.`,
      );
    }
    return state;
  }

  /** Refuse what is done ahead of a change, such as stopping agents for it, while the change itself would be refused. */
  requireChangeable = (): void => void this.changeableState();

  /**
   * Run one change to the open project, synchronously, and record it as one
   * step when the project's state differs afterwards, with who made it and
   * where the spec owner's focus was. Every request that changes the
   * project comes through here. A change inside another is part of it.
   * `movesFocusTo`, read once the change ran, is where a change of the spec
   * owner's moves their focus, such as a signature to the next unit; the
   * step records it with the change. What an agent points the spec owner
   * to within its change is offered once it is made. `description` is what
   * the change was in the words of the module that owns what it changed.
   */
  change = <Result>(
    kind: ChangeKind,
    run: () => Result,
    author: ChangeAuthor = "spec owner",
    movesFocusTo: () => FocusPlace | null = () => null,
    description: string | null = null,
  ): Result => {
    if (this.changing) {
      // A change within another describes the step when the outer one does not.
      this.innerDescription ??= description;
      return run();
    }
    const state = this.changeableState();
    const project = state.project.id;
    const before = this.addressOf(state);
    const startedAt = new Date();
    const focus = this.focus;
    this.changing = true;
    this.pointed = null;
    this.innerDescription = null;
    let made = false;
    // A change to items, not to the whole project, adds to the history of each item it touched.
    const itemsBefore = changesWholeProject(kind) ? null : state.store.state;
    try {
      const result = run();
      if (itemsBefore != null && this.readyState()?.store === state.store) state.store.recordItemHistory(itemsBefore, startedAt.toISOString());
      made = true;
      return result;
    } finally {
      this.changing = false;
      const pointed = this.pointed as Pointed | null;
      this.pointed = null;
      const after = this.readyState();
      if (after != null && after.project.id === project) {
        const address = this.addressOf(after);
        const movedFocusTo = made && author === "spec owner" ? movesFocusTo() : null;
        if (movedFocusTo != null) this.focus = movedFocusTo;
        if (address !== before) {
          this.keeper.record({
            kind,
            description: description ?? this.innerDescription,
            by: author === "spec owner" ? { kind: "spec owner", movedFocusTo } : { kind: "agent", agentId: author.agentId, pointed: made ? (pointed?.places ?? []) : [] },
            focus,
            before,
            after: address,
            startedAt,
          });
          this.cleanUpDue ||= this.keeper.takeGaveWay();
          this.scheduleWrite();
        }
        if (address !== before) this.publish();
      }
      if (this.writeAfterChange) {
        this.writeAfterChange = false;
        this.persistProject();
      }
    }
  };

  /**
   * Run a read of the open project, through the same gate as a change. A
   * read that changes the project throws, since no step records it.
   */
  read = <Result>(run: () => Result): Result => {
    const state = this.changeableState();
    const before = this.addressOf(state);
    const result = run();
    const after = this.readyState();
    if (after != null && after.project.id === state.project.id && this.addressOf(after) !== before) {
      throw new Error("A read changed the project, and no step records it.");
    }
    return result;
  };

  /**
   * Name, in the step the change running now makes, the items, coverages
   * and impacts an agent points the spec owner to, so that undoing or
   * redoing the step shows them.
   */
  pointOut = (places: readonly PointedPlace[]): void => {
    if (!this.changing) throw new Error("Something is named for the spec owner's attention only within a change.");
    if (places.length === 0) throw new Error("A pointer names at least one unit.");
    this.pointed = { places: [...places] };
  };

  /** Let a module decide of the threads of each project store made from now on, in place of parts of the stage rule; given before any project opens. */
  provideThreadRules = (rules: ThreadRulesOf): void => {
    this.threadRules = rules;
  };

  /** What a module keeps beside the open project, as it last kept it; null for nothing. */
  keptBeside = (key: KeptBesideKey): unknown => this.beside[key];

  /** What modules keep beside the open project for each other import in place of it, by its key; the same object until that changes. */
  keptForOtherImports = (): BesideByImport => this.otherImports;

  /**
   * Names what `keptBeside` gives now: another name once another project
   * opens, and once the open one moves to a state of another import in place
   * of it, which brings values of its own. A module takes what it kept from
   * the session whenever the name changes. Null while no project is open.
   */
  keptBesideId = (): string | null => {
    const state = this.readyState();
    return state == null ? null : `${state.project.id}/${importKey(state.store.state)}`;
  };

  /**
   * Keep what a module holds beside the open project and apart from its
   * history, so that no undo, redo or step gone to changes it, but one that
   * takes back or redoes an import in place of the project. The agents'
   * names are written at once, before this returns, since a coding agent's
   * name is kept before name_yourself answers. Every other value is written
   * with the project's next write, as each change ends where storage writes
   * at once and after the debounce elsewhere: written on its own, it could
   * outlive the write of the project it goes with, and a process stopped
   * between the two would hold a value ahead of its project. The agents'
   * names go with it too in a storage that keeps no beside value on its own,
   * and while the project storage holds came from another import, whose
   * agents are others.
   */
  keepBeside = (key: KeptBesideKey, value: unknown): void => {
    const state = this.readyState();
    if (state == null || value === this.beside[key]) return;
    const writeBeside = key === "agents" && this.importStored(state) ? this.persistence.record.writeBeside : null;
    if (writeBeside == null) {
      this.beside = { ...this.beside, [key]: value };
      this.scheduleWrite();
      return;
    }
    // Throws before the value is taken as kept, so a caller that answers a
    // request afterward never answers for a value storage does not hold. The
    // page shows what a failed project write shows; the log keeps the cause.
    try {
      writeBeside.call(this.persistence.record, state.project.id, key, value);
    } catch (error) {
      console.error("Could not persist project changes.", error);
      throw new UserFacingError(getUserFacingErrorMessage(error, projectSaveErrorMessage(this.persistence.traits.name)), error);
    }
    this.beside = { ...this.beside, [key]: value };
    // The last project write already holds this value: nothing left to write
    // for it alone.
    if (this.issued != null) this.issued = { ...this.issued, beside: this.beside };
  };

  /** Whether the project storage last held for certain came from the import the one shown did. */
  private importStored(state: ReadySessionState): boolean {
    const { lastWritten } = this.written;
    return lastWritten != null && this.pieces.has(lastWritten) && this.pieces.importIdAt(lastWritten) === state.store.state.importId;
  }

  /** What modules keep beside the open project for the import a state of it came from, the order of its modules with it: what they keep now for the import shown, and for one nothing is kept for, such as one made on another computer. */
  private besideOf(state: ProjectState): BesideProject {
    const { store } = this.state;
    const now = { ...this.beside, modules: getSnapshot(store).arrangement };
    return importKey(state) === importKey(store.state) ? now : (this.otherImports[importKey(state)] ?? now);
  }

  /** Where the spec owner's focus is now, as their page reports it. */
  reportFocus = (place: FocusPlace | null): void => {
    this.focus = place;
  };

  /** The order the page shows the product level and the open project's modules in. */
  private scopeRank(): ScopeRank {
    const store = this.readyState()?.store;
    return scopeRankOf(scopeIdsInPageOrder(store == null ? [] : store.listedModules.map(({ id }) => id)));
  }

  /** The models the session shows of the open project, for the versions of the product level and the modules they hold. */
  private liveStores(): LiveStoreOf {
    const now = this.modelsNow();
    return (scope) => {
      const live = now(scope.id);
      return live != null && this.pieces.namesContent(scope, moduleContentOf(live)) ? live : null;
    };
  }

  /** The models of the open project's product level and modules now, archived ones included, by id, which name its units and items. */
  private modelsNow(): ModelNowOf {
    const store = this.readyState()?.store;
    return (scopeId) => store?.allScopes.find((scope) => store.idOf(scope) === scopeId) ?? null;
  }

  /**
   * Write the open project, the pieces its history names and the history.
   * This is the only code that writes the stored project; the adapter keeps
   * the order that never leaves a record naming what is not stored. `over`
   * is the outside change the spec owner chose to write over; should the
   * write fail, it still stands.
   */
  private persistProject(over: OutsideChange | null = null): void {
    const state = this.readyState();
    if (state == null) return;
    if (this.changing) {
      this.writeAfterChange = true;
      return;
    }
    const current = state.store.state;
    const address = this.pieces.addressOf(current);
    const history = this.keeper.history;
    const { beside, otherImports } = this;
    // A change tried and taken back leaves a new list that holds the same.
    const arrangement = sharedWith(this.issued?.arrangement, getSnapshot(state.store).arrangement);
    const issued = issuedWriteOf(address, history, beside, otherImports, arrangement, state.project);
    if (sameIssuedWrite(this.issued, issued)) return;
    // Written once the spec owner has chosen which project to keep. Storage
    // would refuse it, and the refusal could arrive after the choice.
    if (this.outsideChange != null) {
      this.writeHeldBack = true;
      return;
    }
    this.issued = issued;
    const pieces = this.pieces.unstored([address, ...this.keeper.roots()], this.storedPieces);
    for (const [piece] of pieces) {
      this.storedPieces.add(piece);
      this.piecesWriting.set(piece, (this.piecesWriting.get(piece) ?? 0) + 1);
    }
    const writtenPieces = (): Address[] =>
      pieces.flatMap(([piece]) => {
        const writing = (this.piecesWriting.get(piece) ?? 1) - 1;
        if (writing > 0) this.piecesWriting.set(piece, writing);
        else this.piecesWriting.delete(piece);
        return writing > 0 ? [] : [piece];
      });
    const before = this.written;
    this.written = { ...before, writing: address, writingIdentity: state.project };
    const sequence = ++this.projectWriteSequence;
    const isLatest = (): boolean => sequence === this.projectWriteSequence;
    const generation = this.operationGeneration;
    const projectId = state.project.id;

    this.lastWrite = this.persistence.projects
      .write({
        project: state.project,
        state: current,
        address,
        pieces,
        ...recordsOfWrite(state.project, address, before, { history, ...beside, modules: arrangement, otherImports }),
        overOutsideChange: over != null,
      })
      .then(
        () => {
          const written = writtenPieces();
          if (this.readyState()?.project.id !== projectId) return;
          // A piece clean-up let go of meanwhile, or a later write still writes, keeps its bytes.
          this.pieces.stored(written.filter((piece) => this.storedPieces.has(piece)));
          this.written = {
            ...(isLatest() ? NOTHING_WRITTEN : this.written),
            lastWritten: address,
            lastWrittenIdentity: state.project,
          };
          if (!isLatest()) return;
          this.setPersistenceNotice("write", null);
          if (this.cleanUpDue) void this.cleanUp(projectId, generation);
        },
        (error: unknown) => {
          writtenPieces();
          for (const [piece] of pieces) this.storedPieces.delete(piece);
          if (isLatest()) this.issued = null;
          if (over != null && this.outsideChange == null && this.readyState()?.project.id === projectId) {
            // The stored project is still the one changed outside, so the choice stands open again.
            this.outsideChange = over;
            this.writeHeldBack = true;
            this.publish();
          } else if (this.outsideChange != null) {
            // Refused because the stored project changed meanwhile: the
            // spec owner's choice settles it.
            this.writeHeldBack = true;
            return;
          }
          console.error("Could not persist project changes.", error);
          if (!isLatest()) return;
          this.setPersistenceNotice(
            "write",
            getUserFacingErrorMessage(error, projectSaveErrorMessage(this.persistence.traits.name)),
          );
        },
      );
  }

  private scheduleWrite(): void {
    if (this.persistence.traits.writesAtOnce === true) {
      // What runs now may ask for a write more than once, as undo does before
      // and after its step moves; it is written once, as soon as it ends, and
      // before the request it serves is answered.
      if (this.writeQueued) return;
      this.writeQueued = true;
      queueMicrotask(() => {
        if (!this.writeQueued) return;
        this.writeQueued = false;
        this.persistProject();
      });
      return;
    }
    if (this.saveTimer != null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistProject();
    }, PROJECT_SAVE_DEBOUNCE_MS);
  }

  /** Write now what waits for the debounce. */
  private flushPendingWrites(): void {
    if (!this.dropPendingWrite()) return;
    this.persistProject();
  }

  /** Stop waiting to write; whether a write waited. */
  private dropPendingWrite(): boolean {
    if (this.writeQueued) {
      this.writeQueued = false;
      return true;
    }
    if (this.saveTimer == null) return false;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    return true;
  }

  /**
   * Follow the open project, from when it is ready until it no longer is:
   * write its store as it changes, record, as its authority, when each
   * change made a register complete, in whichever module or the product
   * level, and hear of changes made to the stored project outside.
   */
  private followProject(state: ReadySessionState): void {
    this.stopFollowing?.();
    const { project, store } = state;
    const stopWriting = onSnapshot(store, () => this.scheduleWrite());
    const stopRecording = recordCompletions(store, () => store.allScopes);
    const stopWatching = this.persistence.outsideChanges?.watch(project.id, (change) => this.outsideChangeObserved(change));
    this.stopFollowing = () => {
      stopWriting();
      stopRecording();
      stopWatching?.();
    };
  }

  /**
   * Stop following the project. Unsaved changes are written first, unless
   * the project is no longer this session's to write: while it is watched,
   * storage knows a change made to it outside.
   */
  private stopFollowingProject(options: { write: boolean } = { write: true }): void {
    if (options.write) this.flushPendingWrites();
    else this.dropPendingWrite();
    this.stopFollowing?.();
    this.stopFollowing = null;
  }

  /**
   * Walk the pieces of the given states, reading from storage those not
   * held. With `hold`, every piece read is held from then on. Resolves to
   * the pieces reached, the files they name, and whether no piece was missing
   * or damaged; stops early once `wanted` turns false. Throws when storage
   * cannot be read, so a clean-up never mistakes an unreadable piece for one
   * nothing needs.
   */
  private async walkPieces(
    projectId: string,
    roots: readonly Address[],
    options: { hold: boolean; wanted: () => boolean },
  ): Promise<{ reached: Set<Address>; files: Set<Address>; whole: boolean }> {
    const reached = new Set<Address>();
    const files = new Set<Address>();
    let whole = true;
    const pending: (readonly [Address, PieceLevel])[] = roots.map((root) => [root, "project"] as const);
    while (pending.length > 0 && options.wanted()) {
      const batch = new Map(pending.splice(-PIECES_READ_AT_ONCE).filter(([address]) => !reached.has(address)));
      for (const address of batch.keys()) reached.add(address);
      await Promise.all(
        [...batch].map(async ([address, level]) => {
          const held = this.pieces.childrenAt(address);
          if (held != null) {
            pending.push(...held);
            for (const file of this.pieces.filesAt(address)) files.add(file);
            return;
          }
          const bytes = await this.persistence.record.readPiece(projectId, address);
          if (bytes == null || (options.hold ? !this.pieces.adopt(address, bytes, level) : addressOfBytes(bytes) !== address)) {
            console.error(`The piece ${address} of the project's history is missing or damaged.`);
            reached.delete(address);
            whole = false;
            return;
          }
          pending.push(...childrenOf(level, bytes));
          for (const file of filesOf(level, bytes)) files.add(file);
        }),
      );
    }
    return { reached, files, whole };
  }

  /**
   * The pieces storage keeps for restore points and the imports their states
   * came from, read from storage without holding them. What the last clean-up
   * found stands while each state it was found from still belongs to a
   * restore point; only the states added since are walked.
   */
  private async storedRestorePointPieces(projectId: string, wanted: () => boolean): Promise<RestorePointPieces> {
    const states = new Set(this.keeper.restorePointStates());
    const known = this.restorePointPieces;
    const found =
      known != null && [...known.states].every((state) => states.has(state))
        ? known
        : { states: new Set<Address>(), pieces: new Set<Address>(), files: new Set<Address>(), imports: new Set<string>() };
    const added = [...states].filter((state) => !found.states.has(state));
    if (added.length === 0) return found;
    const { reached, files } = await this.walkPieces(projectId, added, { hold: false, wanted });
    const imports = await Promise.all(
      added.map(async (state) => {
        const bytes = this.pieces.get(state)?.bytes ?? (await this.persistence.record.readPiece(projectId, state));
        return bytes == null ? [] : [importKey({ importId: importIdOf(bytes) })];
      }),
    );
    const now = {
      states: new Set([...found.states, ...added]),
      pieces: new Set([...found.pieces, ...reached]),
      files: new Set([...found.files, ...files]),
      imports: new Set([...found.imports, ...imports.flat()]),
    };
    if (wanted()) this.restorePointPieces = now;
    return now;
  }

  /** Let go of what modules keep for each import no kept step, restore point or stored project came from, `restorePoints` being those the stored restore points' states came from. */
  private letGoOfOtherImports(restorePoints: ReadonlySet<string>): void {
    const others = Object.entries(this.otherImports);
    if (others.length === 0) return;
    const states = [...this.heldStates(), ...this.keeper.restorePointStates()].filter((address) => this.pieces.has(address));
    const reached = new Set([...restorePoints, ...states.map((address) => importKey({ importId: this.pieces.importIdAt(address) }))]);
    const kept = others.filter(([key]) => reached.has(key));
    if (kept.length === others.length) return;
    this.otherImports = Object.fromEntries(kept);
    this.scheduleWrite();
    this.publish();
  }

  /**
   * Mark and sweep: keep the pieces of every held state, of every restore
   * point and of the open project, and what modules keep for the imports
   * they came from, and delete every other, in memory and in storage; then
   * delete the files none of those pieces names.
   * Pieces only restore points keep are let go of in memory once storage
   * has them. One session is the project's authority, so nothing else adds
   * pieces meanwhile.
   */
  private async cleanUp(projectId: string, generation: number): Promise<void> {
    this.cleanUpDue = false;
    const wanted = (): boolean => this.isOperationCurrent(generation);
    try {
      await this.walkPieces(projectId, this.heldStates(), { hold: true, wanted });
      const { pieces: stored, files, imports } = await this.storedRestorePointPieces(projectId, wanted);
      const state = this.readyState();
      if (!wanted() || state == null || state.project.id !== projectId) return;
      this.letGoOfOtherImports(imports);
      const held = this.pieces.reachable([this.addressOf(state), ...this.heldStates()]);
      // Restore points made since the walk are held whole.
      const restorePoints = new Set([...stored, ...this.pieces.reachable(this.keeper.restorePointStates())]);
      const named = new Set([...files, ...[...held, ...restorePoints].flatMap((address) => this.pieces.filesAt(address))]);
      const unneeded = [...this.storedPieces].filter((address) => !held.has(address) && !restorePoints.has(address));
      this.pieces.retainOnly(
        new Set([...held, ...[...restorePoints].filter((address) => this.pieces.has(address) && !this.storedPieces.has(address))]),
      );
      for (const address of unneeded) this.storedPieces.delete(address);
      if (unneeded.length > 0) await this.persistence.record.deletePieces(projectId, unneeded);
      await this.cleanUpFiles(projectId, named);
    } catch (error) {
      console.error("Could not clean up the project's history.", error);
    }
  }

  /**
   * Delete the project's files but those `named`. One written lately stays,
   * as the page stores a file before the message that names it. They are
   * listed at the first clean-up after the project opens, and again once one
   * named then no longer is.
   */
  private async cleanUpFiles(projectId: string, named: ReadonlySet<Address>): Promise<void> {
    if (this.namedFiles != null && [...this.namedFiles].every((address) => named.has(address))) {
      this.namedFiles = named;
      return;
    }
    const before = Date.now() - UNNAMED_FILE_KEPT_MS;
    const unneeded = (await this.persistence.files.list(projectId)).filter(({ address, writtenAt }) => !named.has(address) && writtenAt < before);
    if (unneeded.length > 0) await this.persistence.files.delete(projectId, unneeded.map(({ address }) => address));
    this.namedFiles = named;
  }

  /** The states whose pieces the session holds: those the history moves between, and those storage holds or is being given. */
  private heldStates(): Address[] {
    return [...this.keeper.heldStates(), ...[this.written.lastWritten, this.written.writing].filter((address) => address != null)];
  }

  /** A file messages name, as the open project keeps it; null for one it does not. */
  file = async (address: string): Promise<FileBytes | null> => {
    const state = this.readyState();
    return state == null || !isAddress(address) ? null : this.persistence.files.read(state.project.id, address);
  };

  /** Where a program outside downloads a file from that the open project keeps, for a few minutes; null where none can. */
  fileLink = async (address: string): Promise<string | null> => {
    const state = this.readyState();
    return state == null || !isAddress(address) ? null : this.persistence.files.link(state.project.id, address);
  };

  /** Hold the project for this session, when sessions share its storage. False while another holds it. */
  private async claimProject(projectId: string, takeOver: boolean): Promise<boolean> {
    const authority = this.authority;
    if (authority == null) return true;
    const previous = this.claiming;
    let settled!: () => void;
    this.claiming = new Promise((resolve) => {
      settled = resolve;
    });
    try {
      await previous;
      if (this.claim?.projectId === projectId) return true;
      this.releaseClaim();
      const held = await authority.claim(projectId, { takeOver });
      if (held == null) return false;
      this.claim = { projectId, held };
      held.onEnd((asked) => this.claimEnded(projectId, asked));
      return true;
    } finally {
      settled();
    }
  }

  private releaseClaim(): void {
    this.claim?.held.release();
    this.claim = null;
  }

  /**
   * Another session took the project. Asked first, this one writes what it
   * has not written yet and waits for it; taken outright, it writes nothing
   * more, since the project is no longer its to write.
   */
  private async claimEnded(projectId: string, asked: boolean): Promise<void> {
    if (this.claim?.projectId !== projectId) return;
    this.claim = null;
    if (asked) {
      this.flushPendingWrites();
      await this.lastWrite;
    }
    const state = this.state;
    if (!("project" in state) || state.project.id !== projectId) return;
    this.beginOperation();
    this.stopFollowingProject({ write: false });
    this.state = { status: "held-elsewhere", project: state.project, ...heldOf(state) };
    this.publish();
  }

  /**
   * Restart whatever `dispose` cancelled: a project load, or following the
   * open project.
   */
  start = (): void => {
    if (this.authority?.watchDeleted != null && this.stopWatchingDeletions == null) {
      this.stopWatchingDeletions = this.authority.watchDeleted((projectId) => this.projectDeletedElsewhere(projectId));
    }
    const state = this.state;
    switch (state.status) {
      case "idle":
      case "load-failed":
      case "held-elsewhere":
        return;
      case "loading-project":
        void this.openProject(state.project);
        return;
      case "ready":
        if (this.stopFollowing == null) this.followProject(state);
    }
  };

  /**
   * Stop autosave after issuing every pending write. Safe to call repeatedly. A later `start` resumes what this
   * cancelled.
   */
  dispose = (): void => {
    if (this.writeHeldBack) {
      console.error(
        `The project in ${this.persistence.traits.name} changed outside Requireganizer, so the changes made since were not saved.`,
      );
    }
    this.stopWatchingDeletions?.();
    this.stopWatchingDeletions = null;
    this.beginOperation();
    this.stopFollowingProject();
  };

  /** Show a project store and persist it. */
  private showStore(project: ProjectIdentity, shown: HeldProject): void {
    const previous = this.readyState();
    this.stopFollowingProject();
    const state: ReadySessionState = {
      status: "ready",
      project,
      ...shown,
      persistenceNotices: previous?.project.id === project.id ? previous.persistenceNotices : {},
    };
    this.state = state;
    this.followProject(state);
    this.persistProject();
    this.publish();
  }

  /**
   * Show another state of the open project and write it like any other
   * change. Importing, undo, redo, going to a step, restoring a restore point
   * and opening the project as it changed outside all show a state this way.
   * What modules keep beside the project stays, unless the state came from
   * another import in place of the project: then what they keep for that
   * import, or what the import made now `brings`, takes its place, and what
   * they kept until now waits for the project to come back. A state that
   * cannot be shown, or that `check` refuses once the project shows it,
   * changes nothing; with `keeps` false, neither does one that is not refused.
   */
  private showState({ store }: ReadySessionState, shown: ProjectState, check: StateCheck, { brings, keeps = true }: { brings?: BesideProject; keeps?: boolean } = {}): void {
    const before = store.state;
    const { arrangement } = getSnapshot(store);
    const { modules } = brings ?? this.besideOf(shown);
    const { look, kept } = check(shown);
    const refusal = store.tried(
      () => {
        // The project's store takes only what differs, and so sends the page only that.
        takeState(store, shown, parseModuleArrangement(modules));
        this.pieces.recogniseLive(store.state, shown);
      },
      () => {
        const found = look();
        if (keeps && found == null) kept();
        return found;
      },
      (found) => keeps && found == null,
    );
    if (refusal != null) throw refusal();
    if (!keeps) return;
    const { beside: besideBefore, otherImports: othersBefore } = this;
    const left = { ...besideBefore, modules: arrangement };
    this.beginOperation();
    try {
      if (importKey(shown) !== importKey(before)) {
        const { [importKey(shown)]: taken, ...others } = othersBefore;
        const { modules: _arrangement, ...beside } = brings ?? taken ?? left;
        this.otherImports = { ...others, [importKey(before)]: left };
        this.beside = beside;
      }
      this.scheduleWrite();
      this.publish();
    } catch (error) {
      this.beside = besideBefore;
      this.otherImports = othersBefore;
      takeState(store, before, arrangement);
      this.scheduleWrite();
      this.publish();
      throw error;
    }
  }

  /** A kept state, put together from its pieces; throws for the spec owner when storage lost one of them. */
  private keptState(address: Address): ProjectState {
    try {
      return this.pieces.stateAt(address);
    } catch (error) {
      console.error(`The state ${address} of the project's history cannot be put together.`, error);
      throw new UserFacingError("That state of the project is no longer stored, so it cannot be brought back.", error);
    }
  }

  /**
   * The stored project as the rule for outside changes reads it, with its
   * state when it can be opened and its pieces held.
   */
  private async readStoredProject(project: ProjectIdentity): Promise<ReadStoredProject> {
    const atOnce = this.persistence.record.readsAtOnce;
    if (atOnce != null) return this.readStoredPieces(project, atOnce);
    let loaded: LoadedProject | null;
    try {
      loaded = await this.persistence.projects.load(project.id);
    } catch (error) {
      return { kind: "unreadable", problem: error instanceof Error ? error.message : String(error) };
    }
    if (loaded == null) return { kind: "missing" };
    const { identity, document } = loaded;
    let state: ProjectState;
    try {
      state = parseProject(document);
    } catch (error) {
      return { kind: "unreadable", problem: invalidProjectProblem(identity.name, error) };
    }
    return { kind: "readable", address: this.pieces.addressOf(state), identity, state };
  }

  /**
   * The stored project as `readStoredProject` reads it, from a storage that
   * reads pieces at once: its state put together from its pieces, each read,
   * checked and parsed once and held from then on without its bytes.
   */
  private readStoredPieces(project: ProjectIdentity, atOnce: PiecesReadAtOnce): ReadStoredProject {
    let stored: { identity: ProjectIdentity; address: Address } | null;
    try {
      stored = atOnce.storedProject(project.id);
      if (stored != null) this.pieces.adoptStored(stored.address);
    } catch (error) {
      return { kind: "unreadable", problem: error instanceof Error ? error.message : String(error) };
    }
    if (stored == null) return { kind: "missing" };
    const { identity, address } = stored;
    try {
      const state = this.pieces.stateAt(address);
      this.pieces.stored(this.pieces.reachable([address]));
      return { kind: "readable", address, identity, state };
    } catch (error) {
      return { kind: "unreadable", problem: invalidProjectProblem(identity.name, error) };
    }
  }

  /** The store of pieces for a project: with a storage that reads pieces at once, one that reads their bytes from it rather than holding them. */
  private pieceStoreFor(projectId: string): PieceStore {
    const atOnce = this.persistence.record.readsAtOnce;
    return new PieceStore(atOnce == null ? null : (address) => atOnce.readPiece(projectId, address));
  }

  /** The state at an address the pieces hold whole and today's parser reads; null for one they do not. */
  private readableState(address: Address): ProjectState | null {
    if (!this.pieces.holdsWhole(address)) return null;
    try {
      return this.pieces.stateAt(address);
    } catch (error) {
      if (error instanceof InvalidJsonError) return null;
      throw error;
    }
  }

  /**
   * Show a project as opening it decides, from the stored project and its
   * history: the stored state, the state the history is at, or that state
   * with the outside change waiting for the spec owner's choice.
   */
  private openStored(project: ProjectIdentity, stored: ReadStoredProject, record: ProjectRecord | null, loaded: ProjectHistory | null): void {
    let history = loaded;
    let opening: Opening<Extract<ReadStoredProject, { kind: "readable" }>> = openingOf(stored, record, history?.currentState ?? null);
    // The state the project was at, as the history keeps it; one no longer stored whole, or not readable, is none.
    const current = "current" in opening ? this.readableState(opening.current) : null;
    if ("current" in opening && current == null) {
      console.error("The project's history names a state that is no longer stored or readable; it starts again.");
      history = null;
      opening = openingOf(stored, record, null);
    }
    let shown: ProjectState;
    let shownAddress: Address;
    let name: string;
    switch (opening.kind) {
      case "cannot open":
        throw new UserFacingError(opening.problem ?? `${project.name} is no longer stored.`);
      case "start":
      case "open stored":
        shown = opening.stored.state;
        shownAddress = opening.stored.address;
        name = opening.stored.identity.name;
        break;
      case "write current":
      case "outside change":
        shown = current!;
        shownAddress = opening.current;
        name = opening.name ?? project.name;
    }
    const opened: ProjectIdentity = { id: project.id, name };
    // Starting, the stored project becomes the one last written, with no steps.
    const kept = opening.kind === "start" || history == null ? EMPTY_HISTORY : history;
    this.beside = opening.kind === "start" || record == null ? NOTHING_BESIDE : { agents: record.agents, delegation: record.delegation, cascades: record.cascades };
    this.otherImports = opening.kind === "start" || record == null ? {} : record.otherImports;
    const arrangement = opening.kind === "start" || record == null ? [] : parseModuleArrangement(record.modules);
    this.written = opening.kind === "start" || record == null ? NOTHING_WRITTEN : recordedWrites(record);
    this.outsideChange = opening.kind === "outside change" ? opening.change : null;
    this.keeper = new HistoryKeeper(this.pieces, { ...kept, currentState: shownAddress, timeZone: this.reportedTimeZone ?? kept.timeZone });
    this.keeper.applyKeepingRule();
    this.cleanUpDue ||= this.keeper.takeGaveWay();
    // A project stored as its record last wrote it is not written again on
    // opening, unless opening changes its history, or the record does not
    // name the identity written yet, without which a change to it is not told.
    this.issued =
      opening.kind === "open stored" && this.written.writing == null && this.written.lastWritten != null && this.written.lastWrittenIdentity != null
        ? issuedWriteOf(this.written.lastWritten, kept, this.beside, this.otherImports, arrangement, opened)
        : null;
    this.focus = null;
    this.beginOperation();
    const showing = heldProject(shown, arrangement, this.threadRules);
    this.pieces.recogniseLive(showing.store.state, shown);
    this.showStore(opened, showing);
  }

  /** Leave whatever is shown and load a project from storage. */
  private openProject(project: ProjectIdentity, options: { takeOver: boolean } = { takeOver: false }): Promise<void> {
    // Finish the outgoing writes before anything is replaced.
    this.flushPendingWrites();
    // The project is read again, so a write held back has nothing to keep.
    this.writeHeldBack = false;
    const generation = this.beginOperation();
    this.stopFollowingProject();
    if (this.claim != null && this.claim.projectId !== project.id) this.releaseClaim();
    this.state = { status: "loading-project", project, ...heldOf(this.state) };
    this.publish();
    this.projectLoad = this.loadProject(project, generation, options.takeOver);
    return this.projectLoad;
  }

  /**
   * Load a project and its history, then show the store. A superseded load
   * is dropped after each await; a failed load ends failed, naming the
   * project, instead of leaving the session loading. Stored data that
   * cannot be read is never replaced.
   */
  private async loadProject(project: ProjectIdentity, generation: number, takeOver: boolean): Promise<void> {
    try {
      const claimed = await this.claimProject(project.id, takeOver);
      if (!this.isOperationCurrent(generation)) {
        // Left meanwhile, such as back to the projects: the claim goes too.
        const current = this.state;
        if ((!("project" in current) || current.project.id !== project.id) && this.claim?.projectId === project.id) {
          this.releaseClaim();
        }
        return;
      }
      if (!claimed) {
        this.state = { status: "held-elsewhere", project, ...heldOf(this.state) };
        this.publish();
        return;
      }
      this.pieces = this.pieceStoreFor(project.id);
      this.restorePointPieces = null;
      this.namedFiles = null;
      const stored = await this.readStoredProject(project);
      const record = await this.persistence.record.load(project.id).catch((error: unknown) => {
        console.error("The project's record could not be read; its history starts again.", error);
        return null;
      });
      const history = historyOf(record);
      const storedPieces = await this.persistence.record.pieceAddresses(project.id);
      if (!this.isOperationCurrent(generation)) return;
      this.storedPieces = new Set(storedPieces);
      // Undo, redo and going to a step are synchronous, so every held
      // state is held first; restore points are read when restored.
      this.keeper = new HistoryKeeper(this.pieces, history ?? EMPTY_HISTORY);
      this.written = record == null ? NOTHING_WRITTEN : recordedWrites(record);
      await this.walkPieces(project.id, this.heldStates(), {
        hold: true,
        wanted: () => this.isOperationCurrent(generation),
      }).catch((error: unknown) => {
        // A state missing a piece is not one the history can show.
        console.error("Some pieces of the project's history could not be read.", error);
      });
      if (!this.isOperationCurrent(generation)) return;
      this.openStored(project, stored, record, history);
      void this.cleanUp(project.id, this.operationGeneration);
    } catch (error) {
      if (!this.isOperationCurrent(generation)) return;
      console.error("Could not load the project.", error);
      this.stopFollowingProject();
      this.state = {
        status: "load-failed",
        project,
        message: getUserFacingErrorMessage(error, PROJECT_LOAD_ERROR_MESSAGE),
        ...heldOf(this.state),
      };
      this.publish();
    }
  }

  /**
   * Write now everything the tab or process would otherwise lose, e.g. on
   * unload; resolves once every write issued is settled.
   */
  flush = (): Promise<void> => {
    this.flushPendingWrites();
    return this.lastWrite;
  };

  /** Rebuild the store from its own snapshot, e.g. after a code reload. */
  reloadStore = (): void => {
    const state = this.state;
    const rebuilt = heldProject(state.store.state, getSnapshot(state.store).arrangement, this.threadRules);
    if (state.status !== "ready") {
      this.state = { ...state, ...rebuilt };
      this.publish();
      return;
    }
    this.beginOperation();
    this.showStore(state.project, rebuilt);
  };

  consumeOverviewSeed = (projectId: string): string | null => {
    const pending = this.pendingOverviewSeed;
    if (pending == null || pending.projectId !== projectId) return null;
    this.pendingOverviewSeed = null;
    return pending.seed;
  };

  selectProject = (
    id: string,
    name: string,
    options?: { overviewSeed?: string },
  ): Promise<void> => {
    // A pending seed stays until a new one replaces it, the user leaves, or
    // another project opens.
    const seed = options?.overviewSeed?.trim();
    if (seed != null && seed.length > 0) {
      this.pendingOverviewSeed = { projectId: id, seed };
    } else if (this.pendingOverviewSeed?.projectId !== id) {
      this.pendingOverviewSeed = null;
    }
    // Clients share the session: selecting the project already open or
    // opening keeps it, rather than reloading it under another client.
    const state = this.state;
    if ((state.status === "loading-project" || state.status === "ready") && state.project.id === id) {
      return this.projectLoad;
    }
    return this.openProject({ id, name });
  };

  /** Open the project another session holds here, once that one has written what it had. */
  takeOverProject = (): Promise<void> => {
    const state = this.state;
    if (state.status !== "held-elsewhere") return Promise.resolve();
    return this.openProject(state.project, { takeOver: true });
  };

  /**
   * A storage that holds one project has nothing to choose from: its project
   * opens, so that an agent can work on it without the spec owner opening the
   * page first. Settles once the project is open or has failed to load, or at
   * once when the storage holds several projects or none.
   */
  openOnlyProject = async (): Promise<void> => {
    if (!this.persistence.traits.singleProject) return;
    const state = this.state;
    if (state.status !== "idle") {
      if (state.status === "loading-project") await this.projectLoad;
      return;
    }
    const projects = await this.persistence.projects.list();
    // Another client opened a project while the list was read.
    if (this.state.status !== "idle") return this.openOnlyProject();
    if (projects.length !== 1) return;
    await this.selectProject(projects[0]!.id, projects[0]!.name);
  };

  private outsideChangeObserved(change: OutsideChange | null): void {
    if (JSON.stringify(change) === JSON.stringify(this.outsideChange)) return;
    this.outsideChange = change;
    // The stored project is again the one the session holds, such as after
    // a checkout back: what was held back is written now.
    if (change == null && this.writeHeldBack) {
      this.writeHeldBack = false;
      this.issued = null;
      this.persistProject();
    }
    this.publish();
  }

  /**
   * Open the stored project that changed outside the session in place of
   * the one on screen: a changed state as one step undo takes back, and the
   * name stored with it, which is no part of the state and so no step.
   */
  openChangedProject = async (check: StateCheck): Promise<void> => {
    const state = this.choosableState();
    const told = this.outsideChange;
    if (told?.kind !== "changed") return;
    if (told.problem != null) throw new UserFacingError(told.problem);
    const generation = this.operationGeneration;
    const stored = await this.readStoredProject(state.project);
    const current = this.readyState();
    if (!this.isOperationCurrent(generation) || current?.project.id !== state.project.id || this.outsideChange == null) {
      return;
    }
    const change = storedProjectChange(stored, this.written);
    if (stored.kind !== "readable") {
      // It changed again meanwhile, into one that cannot be opened.
      this.outsideChange = change;
      this.publish();
      throw new UserFacingError(stored.kind === "missing" ? `The project in ${this.persistence.traits.name} was removed.` : stored.problem);
    }
    if (change?.kind !== "changed" || change.problem != null) {
      // It is again the one Requireganizer wrote.
      this.outsideChangeObserved(change);
      return;
    }
    if (change.contentChanged) {
      const { outsideChange, writeHeldBack } = this;
      this.outsideChange = null;
      this.writeHeldBack = false;
      try {
        this.change("opening a changed project", () => this.showState(current, stored.state, check));
      } catch (error) {
        // The choice between the two projects stands open again.
        this.outsideChange = outsideChange;
        this.writeHeldBack = writeHeldBack;
        throw error;
      }
    }
    const opened = this.readyState()!;
    this.state = { ...opened, project: { ...opened.project, name: stored.identity.name } };
    // Without a changed state, the one on screen may hold what was not written yet, so it goes over the stored one.
    this.writeChosen(change.contentChanged ? null : change);
  };

  /**
   * Write the project on screen over the stored one that changed or was
   * removed outside the session. Whatever took it may have taken its pieces
   * too, so storage is asked first which it holds; until then the change
   * stands and nothing is written.
   */
  keepShownProject = async (): Promise<void> => {
    const state = this.choosableState();
    const change = this.outsideChange;
    if (change == null) return;
    const generation = this.operationGeneration;
    const storedPieces = await this.persistence.record.pieceAddresses(state.project.id);
    // Settled meanwhile, or changed again, into one the spec owner has not chosen over.
    if (!this.isOperationCurrent(generation) || this.readyState()?.project.id !== state.project.id || this.outsideChange !== change) return;
    this.storedPieces = new Set(storedPieces);
    this.writeChosen(change);
  };

  /**
   * Write the project on screen at once, the spec owner's choice made, so
   * that storage soon no longer holds one it did not write. `over` is the
   * outside change it goes over; null where the stored project is the one on
   * screen.
   */
  private writeChosen(over: OutsideChange | null): void {
    this.outsideChange = null;
    this.writeHeldBack = false;
    this.issued = null;
    this.persistProject(over);
    this.publish();
  }

  /**
   * Leave the stored project removed outside the session: write nothing
   * where it was, forget its history and pieces, so no later opening reports
   * the removal again, and close it.
   */
  leaveProjectRemoved = async (): Promise<void> => {
    const state = this.choosableState();
    if (this.outsideChange?.kind !== "removed" || (await this.persistence.projects.load(state.project.id)) != null) {
      throw new UserFacingError(`${state.project.name} is stored again, so it was not left removed.`);
    }
    // Once the history is forgotten, storage reports no outside change; what
    // was held back is still not written where the stored project was.
    const heldBack = this.writeHeldBack;
    this.writeHeldBack = false;
    try {
      await this.persistence.projects.delete(state.project.id);
    } catch (error) {
      this.writeHeldBack ||= heldBack;
      throw error;
    }
    if (this.readyState()?.project.id !== state.project.id) return;
    this.outsideChange = null;
    this.issued = null;
    this.pieces = new PieceStore();
    this.keeper = new HistoryKeeper(this.pieces);
    this.written = NOTHING_WRITTEN;
    this.beside = NOTHING_BESIDE;
    this.otherImports = {};
    this.storedPieces = new Set();
    this.restorePointPieces = null;
    this.closeProject({ write: false });
  };

  /** The open project, while the choice between the two projects can be made. */
  private choosableState(): ReadySessionState {
    const state = this.readyState();
    if (state == null) {
      throw new UserFacingError("Choose which project to keep once the project has finished opening.");
    }
    return state;
  }

  /**
   * Undo the current step, or the one `step` names, wherever the project is,
   * bringing back the project as it was before it. Undo is not itself a
   * step. Resolves to where the focus goes, or null to leave it where it is.
   */
  undo = (step: string | null, check: StateCheck): MovedFocus | null => this.move(this.keeper.undo(step), check);

  /** Redo the step after the current one the project was most recently at, or the one `step` names, bringing back the project as it was after it; resolves as undo does. */
  redo = (step: string | null, check: StateCheck): MovedFocus | null => this.move(this.keeper.redo(step), check);

  private move(move: HistoryMove | null, check: StateCheck): MovedFocus | null {
    const state = this.changeableState();
    if (move == null) return null;
    const shown = this.keptState(move.state);
    this.keeper.prepareMove(move, this.liveStores());
    this.showState(state, shown, check);
    const focus = this.keeper.commitMove(move, this.liveStores(), this.scopeRank());
    this.focus = focus?.place ?? this.focus;
    this.scheduleWrite();
    this.publish();
    return focus;
  }

  /** Every kept step, newest first, with where each stands and what it added, changed or removed, then the start. */
  listSteps = (): ListedSteps => (this.readyState() == null ? { steps: [], start: null } : this.keeper.listSteps(this.modelsNow()));

  /**
   * Go to how the project was after a kept step, on any branch, or before
   * the oldest of them. Like undo and redo it moves within the history and
   * is not itself a step; it leaves the focus where it is.
   */
  goTo = (target: StepListTarget, check: StateCheck): void => {
    this.move(this.keeper.goTo(target), check);
  };

  /** The restore points the keeping rule keeps now, newest first. */
  listRestorePoints = (): ListedRestorePoint[] => (this.readyState() == null ? [] : this.keeper.listRestorePoints());

  /**
   * The project as it was after a kept step or at a restore point, with what
   * bringing it back would add, change or remove, changing nothing. Throws
   * for the spec owner when that state is no longer kept.
   */
  preview = async (target: PreviewTarget): Promise<{ state: ProjectState; difference: StateDifference; heldNow: ReadonlySet<string> }> => {
    const address = await this.earlierState(target, "shown", "That earlier state is no longer kept, so the project shows as it is now.");
    const state = this.keptState(address);
    return { state, difference: this.differenceFromNowOf(address, "shown"), heldNow: this.modulesHeldNow(state) };
  };

  /** The modules of a state that are, by id, exactly as the project holds them now. */
  private modulesHeldNow(state: ProjectState): ReadonlySet<string> {
    const ready = this.readyState();
    if (ready == null) return new Set();
    const now = new Map(ready.store.state.modules.map((module) => [module.id, this.pieces.moduleAddressOf(module)]));
    return new Set(state.modules.filter((module) => now.get(module.id) === this.pieces.moduleAddressOf(module)).map(({ id }) => id));
  }

  /** An item's history as the open project keeps it: when it was added and each version it had; null for an item the module or the product level `scopeId` names does not store, or while no project is open. */
  itemHistory = (scopeId: string, itemId: string): ItemHistory | null => {
    const store = this.readyState()?.store;
    const scope = store?.allScopes.find((candidate) => store.idOf(candidate) === scopeId);
    const item = scope?.storedIndex.get(itemId)?.item;
    return item == null ? null : { addedAt: item.addedAt, versions: item.history };
  };

  /** What bringing back the project as it was after a kept step or at a restore point would add, change or remove, changing nothing. */
  differenceFromNow = async (target: PreviewTarget): Promise<StateDifference> =>
    this.differenceFromNowOf(await this.earlierState(target, "compared"), "compared");

  /**
   * The state after a kept step, before the oldest of them, or at a kept
   * restore point, with all its
   * pieces held. Throws for the spec owner when the project is not open,
   * and when the state is no longer kept, saying so with `noLongerKept`
   * where given; `doing` names what cannot be done.
   */
  private async earlierState(target: PreviewTarget, doing: string, noLongerKept: string | null = null): Promise<Address> {
    const state = this.readyState();
    if (state == null) throw new UserFacingError("The project is not open yet. Try again in a moment.");
    let address: Address | null;
    try {
      address = target.kind === "restore point" ? await this.heldRestorePoint(state.project.id, target.id, doing) : this.keeper.previewState(target);
    } catch (error) {
      if (noLongerKept == null) throw error;
      throw new UserFacingError(noLongerKept, error);
    }
    if (address == null) throw new UserFacingError(`The project was closed before the earlier state could be ${doing}.`);
    return address;
  }

  private differenceFromNowOf(address: Address, doing: string): StateDifference {
    const difference = this.keeper.differenceFromNow(address, this.modelsNow());
    if (difference == null) throw new UserFacingError(`That earlier state is no longer stored, so it cannot be ${doing}.`);
    return difference;
  }

  /**
   * The state of a kept restore point, with all its pieces held, read from
   * storage where needed; null once the project is no longer open. `doing`
   * names what cannot be done when storage lost one of them.
   */
  private async heldRestorePoint(projectId: string, id: string, doing: string): Promise<Address | null> {
    const { state: address } = this.keeper.restorePoint(id);
    const wanted = (): boolean => this.readyState()?.project.id === projectId;
    // A clean-up meanwhile may let go of pieces only restore points keep, so they are read until all are held at once.
    while (!this.pieces.holdsWhole(address)) {
      const { whole } = await this.walkPieces(projectId, [address], { hold: true, wanted });
      if (!wanted()) return null;
      if (!whole) throw new UserFacingError(`That restore point is no longer stored, so it cannot be ${doing}.`);
    }
    return address;
  }

  /** Change the history beside the project, not the project itself, and write it. */
  private historyChanged(): void {
    this.cleanUpDue ||= this.keeper.takeGaveWay();
    this.persistProject();
    this.publish();
  }

  /** Make a restore point of the project on screen under the spec owner's name. */
  makeRestorePoint = (name: string): void => {
    const state = this.changeableState();
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new UserFacingError("Name the restore point.");
    this.keeper.makeRestorePoint({ id: newId(), state: this.addressOf(state), at: new Date().toISOString(), name: trimmed, pinned: false });
    this.historyChanged();
  };

  /**
   * Restore the project to a restore point, as one step of kind restore
   * that undo takes back. Its pieces are read from storage first; the state
   * is then shown inside the gate in one go, so no change lands between.
   */
  restoreToRestorePoint = async (id: string, check: StateCheck): Promise<void> => {
    const state = this.changeableState();
    const address = await this.heldRestorePoint(state.project.id, id, "restored");
    if (address == null) return;
    this.change("restore", () => {
      const current = this.changeableState();
      this.keeper.restorePoint(id);
      this.showState(current, this.keptState(address), check);
    });
  };

  pinRestorePoint = (id: string): void => {
    this.changeableState();
    this.keeper.pinRestorePoint(id);
    this.historyChanged();
  };

  /** Unpinned, an automatic restore point is kept by the keeping rule again, which may let go of it at once. */
  unpinRestorePoint = (id: string): void => {
    this.changeableState();
    this.keeper.unpinRestorePoint(id);
    this.historyChanged();
  };

  deleteRestorePoint = (id: string): void => {
    this.changeableState();
    this.keeper.deleteRestorePoint(id);
    this.historyChanged();
  };

  /**
   * The IANA time zone of a page, whose calendar the keeping rule reads
   * periods in. The open project's history takes it, as does every project
   * opened later.
   */
  reportTimeZone = (timeZone: string): void => {
    if (!isTimeZone(timeZone)) throw new UserFacingError(`${timeZone} is not a time zone.`);
    this.reportedTimeZone = timeZone;
    if (this.readyState() == null || !this.keeper.takeTimeZone(timeZone)) return;
    this.historyChanged();
  };

  /**
   * Remove a project with its history and pieces, as the project list
   * deletes it: one this session has open, or another session holds, is
   * refused with `ProjectOpenError`, unless `closeOpen`, which closes it first.
   */
  deleteProject = (projectId: string, options: DeleteOptions = {}): Promise<void> => this.projectList.delete(projectId, options);

  /** Another session deleted a project; one this session shows as held there is now gone. */
  private projectDeletedElsewhere(projectId: string): void {
    const state = this.state;
    if (state.status !== "held-elsewhere" || state.project.id !== projectId) return;
    this.state = { status: "load-failed", project: state.project, message: "It was deleted in another tab.", ...heldOf(state) };
    this.publish();
  }

  backToProjects = (): void => {
    this.flushPendingWrites();
    this.closeProject({ write: true });
  };

  /** Show no project, giving the open one up; `write` writes what waits for the debounce first. */
  private closeProject(options: { write: boolean }): void {
    this.beginOperation();
    this.pendingOverviewSeed = null;
    this.stopFollowingProject(options);
    this.releaseClaim();
    this.state = { status: "idle", ...heldOf(this.state) };
    this.publish();
  }

  clearPersistenceError = (): void => {
    const state = this.readyState();
    if (state == null || Object.keys(state.persistenceNotices).length === 0) return;
    this.state = { ...state, persistenceNotices: {} };
    this.publish();
  };

  enableModules = (name: string): void => {
    const state = this.readyState();
    if (state == null) return;
    state.store.enableModules(name);
  };

  /** Add a module, giving its id. */
  addModule = (name: string): string => this.changeableState().store.addModule(name);

  /** The move undo, redo or going to a step makes now; null with nothing to undo or redo, and for restoring, which moves nothing within the history. */
  private moveOf(action: HistoryAction): HistoryMove | null {
    switch (action.kind) {
      case "undo":
        return this.keeper.undo(action.step);
      case "redo":
        return this.keeper.redo(action.step);
      case "go to":
        return this.keeper.goTo(action.target);
      case "restore":
        return null;
    }
  }

  /** Throws what refuses a move in the history now, `check` included, changing nothing. */
  checkMove = async (action: HistoryAction, check: StateCheck): Promise<void> => {
    const state = this.readyState();
    if (state == null) return;
    const address = action.kind === "restore" ? await this.heldRestorePoint(state.project.id, action.restorePointId, "restored") : (this.moveOf(action)?.state ?? null);
    if (address != null) this.showState(this.changeableState(), this.keptState(address), check, { keeps: false });
  };

  /** A move in the history as the spec owner is asked about it now, with who made the step it takes back or makes again, if it does either. */
  askedMove = (action: HistoryAction): { asked: AskedMove; by: StepAuthor | null } => {
    const found = this.moveOf(action);
    const step = found == null || found.direction === "go to" ? null : found.step;
    return { asked: { question: newId(), step: step?.id ?? null, from: this.keeper.currentTarget }, by: step?.by ?? null };
  };

  /** The spec owner is asked about a move in the history through a connection: no step gives way until that question ends or its connection does. */
  moveQuestionAsked = ({ question }: AskedMove, connection: string): void => this.keeper.questionAsked(question, connection);

  /** The spec owner answered a question about a move in the history, or gave it up. */
  moveQuestionEnded = (question: string): void => this.keeper.questionEnded(question);

  /** A connection ended, and with it every question about a move in the history asked through it. */
  connectionEnded = (connection: string): void => this.keeper.connectionEnded(connection);

  /** What showing `state`, one the history keeps, in place of the project changes. */
  changesTo = (state: ProjectState): StateChanges => this.keeper.changesTo(this.pieces.addressOf(state));

  /** What changed since the project was at `from`, a step or the start, null for before any step was kept, that showing `state` changes too, and who changed it; null for nothing. Throws when that step or that start is no longer kept. */
  changedSince = (from: StepListTarget | null, state: ProjectState): { by: StepAuthor[]; changes: StateChanges } | null =>
    this.keeper.changedSince(from, this.pieces.addressOf(state));

  /** Throws when the name is empty, invalid, or another module has it. */
  renameModule = (id: string, name: string): void => {
    this.readyState()?.store.renameModule(id, name);
  };

  /**
   * Rejects when the name is empty or another project has it. The name is
   * the project's identity, not its state, so renaming is no change to it;
   * the next write stores the name.
   */
  renameProject = async (name: string): Promise<void> => {
    const state = this.readyState();
    if (state == null) return;
    const projectId = state.project.id;
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new UserFacingError("Name the project.");
    const projects = await this.persistence.projects.list();
    if (hasProjectName(projects.filter(({ id }) => id !== projectId), trimmed)) {
      throw new UserFacingError(`A project named “${trimmed}” already exists.`);
    }
    const current = this.readyState();
    if (current == null || current.project.id !== projectId) return;
    this.state = { ...current, project: { ...current.project, name: trimmed } };
    this.persistProject();
    this.publish();
  };

  /** Rename a project the project list shows, open or not, as the project list renames it. */
  renameListedProject = (projectId: string, name: string): Promise<void> => this.projectList.rename(projectId, name);

  archiveModule = (id: string): void => {
    const state = this.readyState();
    state?.store.archiveModule(id, new Date().toISOString());
  };

  /** Bring an archived module back to the end of the list, as it was when it was archived. */
  bringBackModule = (id: string): void => {
    this.readyState()?.store.bringBackModule(id);
  };

  /**
   * Move a module to another place in the list, counting from 0. The
   * arrangement is no part of the project's state, so this records no step
   * and makes nothing signable.
   */
  moveModule = (id: string, place: number): void => {
    this.readyState()?.store.moveModule(id, place);
  };

  /**
   * Replace the open project with the one an exported file holds, its
   * modules arranged in the file's order. Run inside the gate as an import,
   * it is one step undo takes back. Throws what is wrong with the file,
   * changing nothing. The project has the agents, the cascades and what else
   * the file holds beside its project, and nothing of its own, which waits
   * with the states before the import and comes back with them.
   */
  importProjectFile = (text: string, fileName: string, check: StateCheck): void => {
    const state = this.changeableState();
    const imported = importedInPlace(text, fileName);
    this.showState(state, imported.state, check, { brings: { ...imported.beside, modules: null } });
  };

  /**
   * The bytes of an export of the open project, or of one of its restore
   * points, with the options given. Beside the project it holds what modules
   * keep for the import its state came from: the cascades of the threads it
   * holds, the agents, and what Delegation keeps of those threads, without
   * its times where the export leaves out those of its threads.
   */
  exportProject = async (options: ExportOptions, restorePointId?: string): Promise<string> => {
    const state = this.readyState();
    if (state == null) throw new UserFacingError("Export once the project has finished opening.");
    let exported = state.store.state;
    if (restorePointId != null) {
      const address = await this.heldRestorePoint(state.project.id, restorePointId, "exported");
      if (address == null) throw new UserFacingError("The project was closed before the restore point was exported. Open it and export again.");
      exported = this.keptState(address);
    }
    const { modules, agents, cascades, delegation } = this.besideOf(exported);
    return buildExport(arrangedState(exported, parseModuleArrangement(modules)), options, (held, withThreadTimes) => {
      const threads = threadsOf(held);
      return {
        cascades: exportedCascades(cascades, threads),
        agents: exportedAgents(agents),
        delegation: exportedDelegation(delegation, threads, withThreadTimes),
      };
    });
  };

  /** Create an empty project, as the project list creates it. */
  createProject = (name: string): Promise<ProjectIdentity> => this.projectList.create(name);

  /** Store the project an exported file holds as a new one, as the project list imports it. */
  importNewProject = (text: string, fileName: string, name?: string): Promise<ProjectIdentity> =>
    this.projectList.importNew(text, fileName, name);
}
