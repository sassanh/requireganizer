import type { IJsonPatch } from "mobx-state-tree";

import type { AgentsHostApi, AgentsHostEvent, KeptAgents } from "agents";
import type { CascadesHostApi, CascadesHostEvent, ReachedThread } from "cascades";
import type { AssignTarget, ConcernedThread, ConfirmationNote, DelegationHostApi, DelegationHostEvent, MoveRequest } from "delegation";
import type { AskedMove, FocusPlace, HistoryAction, ListedRestorePoint, ListedSteps, MovedFocus, PreviewTarget, StateDifference, StepListTarget } from "history";
import type { UnitTextPart } from "lib/errors";
import type { DeleteOptions, ProjectIdentity } from "lib/projectStorage";
import type { ProjectSessionSnapshot } from "project-session";
import type { ExportOptions, ModuleContent, ModuleState, ProjectState } from "storage";
import type { ClientPersistence, StorageTraits } from "storage/persistence";
import type { ItemHistory, SignatureFocusMove } from "workflow";

/**
 * The messages between a project host (the authority) and its clients
 * (replicas). Every message is plain JSON: the in-process link round-trips
 * each one through JSON so that nothing works here that a socket would break.
 * Over a socket, a message too long for one frame goes in pieces (see pieces.ts).
 */

/**
 * The version of these messages. A link between processes that may run
 * different builds checks it before any message is exchanged; change it
 * whenever a message changes shape.
 */
export const PROTOCOL_VERSION = 49;

/**
 * WebSocket close codes a host server ends a connection with when connecting
 * again cannot help. Any other close is a lost connection, worth retrying.
 */
export const LINK_CLOSE_CODES = {
  /** The page and the server speak different protocol versions. */
  outdated: 4001,
  /** The server does not accept this page, such as after a token change. */
  refused: 4003,
  /** The link names a project the server does not hold, such as one deleted meanwhile. */
  missing: 4004,
  /** The project's server started too often and no longer opens it by itself; the close's reason is the stop, as JSON. */
  stopped: 4005,
} as const;

/** That a project's server started `starts` times within `minutes` minutes, and stopped, at `at`, instead of opening the project once more. */
export interface ServerStop {
  starts: number;
  minutes: number;
  at: string;
}

/** The path a host server accepts WebSocket connections on. */
export const LINK_PATH = "/connect";

/**
 * The query parameter of the link that names the project the page shows,
 * for a host that serves each project at a link of its own. A host that
 * serves all its projects at one link reads no such parameter.
 */
export const LINK_PROJECT_PARAMETER = "project";

/** The query parameter of the link that asks a stopped server to open the project again. */
export const LINK_TRY_AGAIN_PARAMETER = "again";

/**
 * One step from a store node to a child: a property name or array index,
 * or the identifier of an array item that has one, so the address keeps
 * naming the same item while other items are inserted or removed.
 */
export type AddressStep = string | { id: string };

/**
 * A store action a replica forwards, addressed by the store image it was
 * called on and the address of the product level or module it was called
 * on. The host refuses it once it holds another store, so an action never
 * lands on a project it was not meant for.
 */
export interface StoreActionCall {
  store: string;
  address: AddressStep[];
  name: string;
  args: unknown[];
  /** Where the action moves the spec owner's focus, for one that does, such as a signature. */
  focusMove?: SignatureFocusMove;
  /** What the spec owner confirmed to carry the action out, such as the threads whose agents it stops. */
  confirmed?: string[];
  /** For a message from the spec owner in a thread: whom the thread is assigned to as it is sent. */
  assignTo?: AssignTarget;
}

/** What a store action returned, and where it moved the spec owner's focus, as the step records it. */
export interface StoreActionOutcome {
  result: unknown;
  focusMovedTo: FocusPlace | null;
}

/** The groups of storage operations a client may call. */
export type PersistenceGroup = Exclude<keyof ClientPersistence, "traits">;

/** One call on the host's persistence adapter. */
export interface PersistenceCall {
  group: PersistenceGroup;
  method: string;
  args: unknown[];
}

/**
 * Every adapter method a client may call, per group. Typed so that it lists
 * exactly what `ClientPersistence` offers, and the host refuses anything
 * that is not listed. Nothing a client calls writes a project: the host
 * does, through its session.
 */
export const PERSISTENCE_METHODS: {
  [Group in PersistenceGroup]: Record<keyof ClientPersistence[Group], true>;
} = {
  projects: { list: true },
};

/** What a host serves, the Agents, Cascades and Delegation modules' parts included. A request names one member and passes its arguments. */
export interface HostApi extends AgentsHostApi, CascadesHostApi, DelegationHostApi {
  selectProject(
    id: string,
    name: string,
    options?: { overviewSeed?: string },
  ): Promise<void>;
  backToProjects(): void;
  clearPersistenceError(): void;
  enableModules(name: string): void;
  /** Gives the id of the module added. */
  addModule(name: string): string;
  archiveModule(id: string, confirmed?: string[]): void;
  /** Bring an archived module back into the list of modules. */
  bringBackModule(id: string, confirmed?: string[]): void;
  renameModule(id: string, name: string): void;
  /** Move a module to another place in the list of modules, counting from 0. */
  moveModule(id: string, place: number): void;
  renameProject(name: string): Promise<void>;
  /** Rename a project the project list shows, open or not. */
  renameListedProject(projectId: string, name: string): Promise<void>;
  /** Create an empty project; resolves to its identity. */
  createProject(name: string): Promise<ProjectIdentity>;
  /** Store the project an exported file's text holds as a new one, under `name`, or named after the file without one; resolves to its identity. */
  importNewProject(text: string, fileName: string, name?: string): Promise<ProjectIdentity>;
  /** Open here the project another session holds, once it has written what it had. */
  takeOverProject(): Promise<void>;
  /** Replace the open project with the one an exported file's text holds, as a step of kind import; refused as undo is while it concerns threads agents have. */
  importProjectFile(text: string, fileName: string, confirmed?: string[]): Promise<void>;
  /** The export of the open project, or of one of its restore points, as the bytes of its file. */
  exportProject(options: ExportOptions, restorePointId?: string): Promise<string>;
  /** Open the project as storage now holds it, after it changed outside the host. */
  openChangedProject(confirmed?: string[]): Promise<void>;
  /** Write the shown project over the stored one that changed or was removed outside the host. */
  keepShownProject(): Promise<void>;
  /** Leave the stored project removed outside the host: close it and forget its history, writing nothing where it was. */
  leaveProjectRemoved(): Promise<void>;
  /**
   * Undo the current step; not itself a step. Resolves to where the focus
   * goes, or null to leave it. Refused while it concerns what `confirmed`
   * does not name: threads agents have; what is outside the cascade gone
   * through; and, once the spec owner was asked about it, what changed since
   * that it takes back too. With `asked`, it undoes the step they were asked
   * about, wherever the project is now. This holds for redo, goTo and
   * restoreToRestorePoint too.
   */
  undo(request: MoveRequest): Promise<MovedFocus | null>;
  /** Redo the step undo last left; resolves as undo does. */
  redo(request: MoveRequest): Promise<MovedFocus | null>;
  /** Refused as undo, redo, goTo or restoreToRestorePoint would be with nothing confirmed, to say what it concerns now; changes nothing. */
  checkMove(action: HistoryAction, request: MoveRequest): Promise<void>;
  /** Every kept step, newest first, with what it added, changed or removed, then the start, before the oldest of them. */
  listSteps(): ListedSteps;
  /** Go to how the project was after a kept step or before the oldest of them, as undo and redo move, recording no step. */
  goTo(target: StepListTarget, request: MoveRequest): Promise<void>;
  /** The kept restore points, newest first. */
  listRestorePoints(): ListedRestorePoint[];
  /** What bringing back the project as it was after a kept step or at a restore point would add, change or remove; changes nothing. */
  differenceFromNow(target: PreviewTarget): Promise<StateDifference>;
  /** The project as it was after a kept step or at a restore point, with how it differs from now; changes nothing. */
  preview(target: PreviewTarget): Promise<{ state: SentPreviewState; difference: StateDifference }>;
  /** An item's history: when it was added and each version it had, with when it was made and the signatures given to it; null for an item the module or the product level `scopeId` names does not store. The page's copy of the project holds no item's versions. */
  itemHistory(scopeId: string, itemId: string): ItemHistory | null;
  /** Where the spec owner's focus is now. */
  reportFocus(place: FocusPlace | null): void;
  /** Make a restore point of the shown project under a name. */
  makeRestorePoint(name: string): void;
  /** Restore the project to a restore point, as a step of kind restore. */
  restoreToRestorePoint(restorePointId: string, request: MoveRequest): Promise<void>;
  pinRestorePoint(restorePointId: string): void;
  unpinRestorePoint(restorePointId: string): void;
  deleteRestorePoint(restorePointId: string): void;
  /** The page's IANA time zone, whose calendar the keeping rule of restore points reads. */
  reportTimeZone(timeZone: string): void;
  /** Remove a project; refused while it is open unless `closeOpen`, and while another tab holds it. */
  deleteProject(projectId: string, options?: DeleteOptions): Promise<void>;
  runStoreAction(call: StoreActionCall): StoreActionOutcome;
  runPersistence(call: PersistenceCall): unknown;
}

export type RequestName = keyof HostApi;

export interface RequestMessage {
  type: "request";
  id: number;
  name: RequestName;
  args: unknown[];
}

/** A failure as it crosses the link; the name keeps user-facing errors recognizable. */
export interface WireError {
  name: string;
  message: string;
  /** For an action refused until the spec owner confirms what it concerns: what that is, and, for a move in the history, the move as they are asked about it. */
  confirmation?: { threads: readonly ConcernedThread[]; notes: readonly ConfirmationNote[]; asked: AskedMove | null };
  /** For a change of the spec owner's refused because it would make cascades' Holds overlap: the threads of those cascades. */
  reached?: readonly ReachedThread[];
  /** For a user-facing failure whose message names units: the message with them. */
  text?: readonly UnitTextPart[];
}

export type ResponseMessage = { type: "response"; id: number } & (
  | { ok: true; value: unknown }
  | { ok: false; error: WireError }
);

type WithoutStore<Snapshot> = Snapshot extends unknown
  ? Omit<Snapshot, "store">
  : never;

/** The session as a client sees it; the store travels separately. */
export type SessionView = WithoutStore<ProjectSessionSnapshot>;

/**
 * A project store the host started holding: its snapshot, with an id no
 * other image of any host shares, so forwarded actions name the store they
 * meant even across a host restart.
 */
export interface StoreImage {
  id: string;
  snapshot: unknown;
}

/** A module of an earlier state as sent: its content is left out when it is the content the client holds of that module now. */
export type SentModuleEntry = Omit<ModuleState, "content"> & {
  content?: ModuleContent;
};

/**
 * An earlier state as sent. A module's content is left out when it is the
 * content the client holds of that module now, the host's changes before the
 * answer included.
 */
export interface SentPreviewState extends Omit<ProjectState, "modules"> {
  modules: SentModuleEntry[];
}

/** What clients know about the host itself rather than the project it shows. */
export interface HostInfo {
  /** The storage behind the host. */
  storage: StorageTraits;
  /**
   * For a host that serves each project at a link of its own, and the
   * project list at the link that names none, such as the hosted one: a
   * page reconnects as it opens a project or goes back to the list. Absent
   * for a host that serves everything at one link.
   */
  projectLinks?: ProjectLinks;
}

/** How a host that serves each project at a link of its own reaches each one. */
export interface ProjectLinks {
  /** The path a coding agent reaches a project at over MCP, which the project's id ends, such as `/mcp/`. */
  mcpPath: string;
}

/** What the project's store went through since the previous update, sent as one message so a client applies a host change whole. */
export interface StoreUpdate {
  patches: IJsonPatch[];
}

export type HostEvent =
  | { type: "host"; info: HostInfo }
  | {
      type: "session";
      session: SessionView;
      /** Present when the host holds another project store. */
      store?: StoreImage;
    }
  | { type: "store-update"; update: StoreUpdate }
  | AgentsHostEvent
  | CascadesHostEvent
  | DelegationHostEvent;

export interface EventMessage {
  type: "event";
  event: HostEvent;
}

export type ClientMessage = RequestMessage;
export type HostMessage = ResponseMessage | EventMessage;

/** Why a link ended without the client closing it. */
export interface LinkClosed {
  /** False when connecting again cannot help, such as for an outdated page. */
  retry: boolean;
  /** What happened and what to do, for the person using the page. */
  message: string;
  /** The link named a project the host does not hold, so the project list's link is the one to use. */
  missing?: true;
  /** The project's server is stopped: connecting again helps only once it is asked to open the project again. */
  stopped?: true;
}

export interface ClientConnectionListener {
  message(message: HostMessage): void;
  /** Called at most once; no message follows it. */
  closed(reason: LinkClosed): void;
}

/**
 * The client end of a link to a host. Messages arrive in the order the host
 * sent them; a response follows every event the host sent before it.
 */
export interface ClientConnection {
  /**
   * Send a message to the host. `onSent`, when given, hears the share of the
   * message that has left this side, from 0 to 1, as it goes, and 1 once it
   * has all gone; a link that sends at once tells 1 alone.
   */
  send(message: ClientMessage, onSent?: (fraction: number) => void): void;
  subscribe(listener: ClientConnectionListener): () => void;
  close(): void;
}

/** The host end of one client's link. */
export interface HostLink {
  receive(message: ClientMessage): void;
  close(): void;
}

/**
 * What a client takes from its link. A client that only reaches the project's
 * modules, such as a coding agent, takes no store: the store is the largest
 * part of the project, and a client that never shows it needs no copy.
 */
export interface HostLinkOptions {
  /** Whether the client takes the project's store; true unless given. */
  store?: boolean;
  /**
   * Close the link from the host's side, such as when the spec owner
   * disconnects the coding agent it serves: the client hears a lost
   * connection and connects again, as a new connection does. A link given
   * no way to close is never closed by the host.
   */
  end?: () => void;
  /** Where the agents a coding agents' link serves are kept, for a link that comes back after the process serving the project started anew. */
  keptAgents?: KeptAgents;
}

/** A host that clients connect to; each connection gets its own link. */
export interface HostEndpoint {
  connect(send: (message: HostMessage) => void, options?: HostLinkOptions): HostLink;
}
