import { runInAction } from "mobx";
import {
  addMiddleware,
  applyPatch,
  getSnapshot,
  type IAnyStateTreeNode,
} from "mobx-state-tree";

import { AgentsClient, type AgentsHostApi, type AgentsRequest } from "agents";
import { CascadesClient, type CascadesHostApi, type CascadesRequest, HoldsReachedError } from "cascades";
import {
  addressOf,
  type ClientConnection,
  type HostApi,
  type HostEvent,
  type HostInfo,
  type HostMessage,
  type LinkClosed,
  PERSISTENCE_METHODS,
  type PersistenceCall,
  type RequestMessage,
  type RequestName,
  type ResponseMessage,
  type SentModuleEntry,
  type SentPreviewState,
  type SessionView,
  type StoreUpdate,
  type WireError,
  wireArguments,
} from "connection";
import { type AssignTarget, ConfirmationNeededError, DelegationClient, type DelegationHostApi, type DelegationRequest, type MoveRequest, storeActionName } from "delegation";
import type { FocusPlace, HistoryAction, ListedRestorePoint, ListedSteps, PreviewTarget, StateDifference, StepListTarget } from "history";
import { UnitText, UserFacingError } from "lib/errors";
import { type DeleteOptions, type ImportProgress, type ProjectIdentity, ProjectOpenError } from "lib/projectStorage";
import { blankProjectState, createProjectStore, type ProjectStore } from "modules";
import type { ProjectSessionSnapshot } from "project-session";
import { type ExportApart, exportApart, type ExportOptions, exportWithFiles, type ModuleContent, moduleContentOf, type ModuleState, type ProjectState, sharedWith } from "storage";
import type { ClientPersistence, PageFiles } from "storage/persistence";
import type { Store } from "store";
import type { ItemHistory, SignatureFocusMove } from "workflow";

import { MessageFiles } from "./messageFiles";
import { PageUploads } from "./pageUploads";

type Result<Name extends RequestName> = Awaited<ReturnType<HostApi[Name]>>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

interface QueuedRequest extends PendingRequest {
  message: RequestMessage;
  /** Hears the share of the request that has left the page, as it goes, and nothing once it is answered. */
  onSent?: (fraction: number) => void;
}

/** The first wait before connecting again after a lost connection; it doubles up to the maximum. */
const FIRST_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 8000;

function errorFromWire(error: WireError): Error {
  if (error.confirmation != null) return new ConfirmationNeededError(error.confirmation.threads, error.confirmation.notes, error.confirmation.asked);
  if (error.reached != null) return new HoldsReachedError(error.reached);
  if (error.name === "UserFacingError") return new UserFacingError(error.text == null ? error.message : new UnitText(error.text));
  if (error.name === "ProjectOpenError") return new ProjectOpenError(error.message);
  const rebuilt = new Error(error.message);
  rebuilt.name = error.name;
  return rebuilt;
}

/**
 * Whether the client reaches its host. A lost connection is retried; a
 * failed one cannot be, and every request fails with its message. One to a
 * stopped server is opened again by `tryAgain`, and requests wait for it.
 */
export type ConnectionStatus =
  | { state: "connecting" }
  | { state: "open" }
  | { state: "reconnecting"; message: string }
  | { state: "stopped"; message: string }
  | { state: "failed"; message: string };

/** Modules as sent, each left out content taken from what the client holds, `heldContent`. */
function receivedModules(sent: readonly SentModuleEntry[], heldContent: (scopeId: string) => ModuleContent | null): ModuleState[] {
  return sent.map((entry): ModuleState => {
    if (entry.content != null) return { ...entry, content: entry.content };
    const content = heldContent(entry.id);
    if (content == null) {
      throw new Error(`The project host left out module ${entry.id}, which this client never received.`);
    }
    return { ...entry, content };
  });
}

/**
 * The session as a page shows it: what the host holds, with the module or the
 * product level this page looks at, `shown`, named by `shownId`.
 */
export type ShownSnapshot = ProjectSessionSnapshot & { shown: Store; shownId: string };

/** The session as a client shows it: the view the host sent, with the project store the client holds and the scope of it `asked` names where the store can show it, else its first listed module. */
function snapshotFrom(view: SessionView, store: ProjectStore, asked: string | null): ShownSnapshot {
  const shown = store.shownScope(asked);
  return { ...view, store, shown, shownId: store.idOf(shown) };
}

/** An earlier state of the project a client shows in place of the project now, and how it differs from now. */
export interface ShownPreview {
  target: PreviewTarget;
  difference: StateDifference;
}

/** An earlier state as a client shows it, read only. */
interface Preview extends ShownPreview {
  store: ProjectStore;
}

const PREVIEW_REFUSAL = "This is a preview of an earlier state. Close it to change the project.";

const attachmentsNotImported = (fileName: string): string =>
  `${fileName} was not imported, and nothing changed. Its attachments could not be uploaded. Try again, or reload the page.`;

const NOT_OPEN_REFUSAL = "The project is still opening. Try again once it shows.";

/** The files of a client given none. */
const UNREACHED_FILES: PageFiles = {
  read: () => Promise.reject(new Error("This client reaches no files.")),
  write: () => Promise.reject(new Error("This client reaches no files.")),
};

/** A root action called on a replica, as its middleware sees it. */
interface RootActionCall {
  context: IAnyStateTreeNode;
  name: string;
  args: unknown[];
}

/** The requests that change the project or what it shows, which a client refuses while it shows a preview. */
const REFUSED_DURING_PREVIEW: ReadonlySet<RequestName> = new Set<RequestName>([
  "runStoreAction",
  "undo",
  "redo",
  "goTo",
  "restoreToRestorePoint",
  "importProjectFile",
  "enableModules",
  "addModule",
  "archiveModule",
  "bringBackModule",
  "renameModule",
  "moveModule",
]);

/** The requests whose repeat means doing it again, not the same intent; see `ProjectClient.sendRequest`. */
const REPEATED_AS_MEANT: ReadonlySet<RequestName> = new Set<RequestName>(["undo", "redo"]);

/**
 * A request whose answer was lost with the connection: the host may or may
 * not have carried it out.
 */
export class ConnectionLostError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionLostError";
  }
}

/**
 * A client of a project host: the link it speaks over, the requests it sends,
 * the agents it reaches and what the host says of itself. It holds no copy of
 * the project's store; the page's `ProjectClient` adds the replica it shows,
 * while a coding agent's client, which never shows the project, is this alone.
 */
export class HostClient {
  private readonly connect: (options: { tryAgain: boolean }) => ClientConnection;
  /** The time zone this client reports to every host it connects to; null for a client that has none to report. */
  private readonly timeZone: string | null;
  private connection: { link: ClientConnection; stopListening: () => void } | null = null;
  private opened = false;
  protected connectionStatus: ConnectionStatus = { state: "connecting" };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = FIRST_RECONNECT_DELAY_MS;
  /** Sent requests waiting for their answer. */
  private readonly pending = new Map<number, PendingRequest>();
  /** Requests made before a connection opened; sent in order once one has. */
  private readonly queued: QueuedRequest[] = [];
  protected readonly listeners = new Set<() => void>();
  private nextRequestId = 0;
  protected hostInfo: HostInfo = {
    storage: { singleProject: false, name: "storage" },
  };
  /** The agents and templates, and the coding agent this client is when it is one. */
  readonly agents: AgentsClient;

  constructor(connect: (options: { tryAgain: boolean }) => ClientConnection, options: { timeZone?: string } = {}) {
    this.connect = connect;
    this.timeZone = options.timeZone ?? null;
    this.agents = new AgentsClient(
      ((name: keyof AgentsHostApi, ...args: unknown[]) => this.request(name, ...(args as never))) as AgentsRequest,
      () => this.notify(),
    );
  }

  /**
   * Connect to the host and send the requests made meanwhile. The host
   * answers with its current session, and its store to a client that takes
   * one, replacing whatever this client held before. A connection the host
   * side loses is opened again until it opens or fails for good. Returns the
   * disconnect.
   *
   * Requests sent and not yet answered fail whenever a connection ends,
   * since their answers can no longer arrive. Requests made while no
   * connection is open wait until one opens: a connection counts as open
   * once the host's first message arrives on it, so an attempt that fails
   * before that never takes them with it.
   */
  open(): () => void {
    if (this.opened) throw new Error("The project client is already connected.");
    this.opened = true;
    this.attach();
    return () => {
      if (!this.opened) return;
      this.opened = false;
      this.clearReconnect();
      this.detach(new Error("The connection to the project host is closed."));
      this.reconnectDelay = FIRST_RECONNECT_DELAY_MS;
      this.setConnectionStatus({ state: "connecting" });
    };
  }

  /** Whether the host is reachable; notified through `subscribe`. */
  getConnectionStatus = (): ConnectionStatus => this.connectionStatus;

  /** Whether a request failed because the connection ended before it was answered. */
  isConnectionLost = (error: unknown): boolean => error instanceof ConnectionLostError;

  /** What the host reported about itself; notified through `subscribe`. */
  getHostInfo = (): HostInfo => this.hostInfo;

  // Public operations are arrow properties: React context passes them to
  // consumers as bare callbacks, where prototype methods would lose `this`.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  protected notify(): void {
    for (const listener of this.listeners) listener();
  }

  /** Ask the stopped server to open the project again. */
  tryAgain = (): void => {
    if (!this.opened || this.connectionStatus.state !== "stopped") return;
    this.setConnectionStatus({ state: "connecting" });
    this.attach({ tryAgain: true });
  };

  private attach(options: { tryAgain: boolean } = { tryAgain: false }): void {
    let link: ClientConnection;
    try {
      link = this.connect(options);
    } catch (error) {
      this.linkClosed({
        retry: false,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const stopListening = link.subscribe({
      message: (message) => {
        if (this.connection?.link !== link) return;
        if (this.connectionStatus.state !== "open") {
          this.reconnectDelay = FIRST_RECONNECT_DELAY_MS;
          this.setConnectionStatus({ state: "open" });
          // Each host hears the time zone first, a restarted one included.
          if (this.timeZone != null) {
            this.request("reportTimeZone", this.timeZone).catch((error: unknown) =>
              console.error("Could not report the time zone to the project host.", error),
            );
          }
          this.agents.connected();
          for (const request of this.queued.splice(0)) this.send(link, request);
        }
        this.receive(message);
      },
      closed: (reason) => {
        if (this.connection?.link !== link) return;
        this.detach(new ConnectionLostError(reason.message), { closeLink: false });
        this.linkClosed(reason);
      },
    });
    this.connection = { link, stopListening };
  }

  /** End the current connection; requests waiting for its answers fail with `error`. */
  private detach(error: Error, options: { closeLink: boolean } = { closeLink: true }): void {
    const connection = this.connection;
    if (connection == null) return;
    this.connection = null;
    connection.stopListening();
    if (options.closeLink) connection.link.close();
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  /**
   * Connect again at once, to the link `connect` now gives, as a page that
   * goes from one project's link to another's does. Requests sent and not
   * yet answered fail as they would with a lost connection; those made from
   * now on wait for the new link.
   */
  protected relink(): void {
    if (!this.opened) return;
    this.clearReconnect();
    this.detach(new ConnectionLostError("The page moved to another project's connection before this was answered."));
    this.reconnectDelay = FIRST_RECONNECT_DELAY_MS;
    this.setConnectionStatus({ state: "connecting" });
    this.attach();
  }

  /**
   * Called when the link named a project its host does not hold; true when
   * this client connected elsewhere instead. One that connects to one host
   * only has nowhere else to go.
   */
  protected linkMissing(): boolean {
    return false;
  }

  private linkClosed(reason: LinkClosed): void {
    if (reason.missing === true && this.linkMissing()) return;
    if (reason.stopped === true) {
      this.setConnectionStatus({ state: "stopped", message: reason.message });
      return;
    }
    if (!reason.retry) {
      this.setConnectionStatus({ state: "failed", message: reason.message });
      const failure = new UserFacingError(reason.message);
      for (const request of this.queued.splice(0)) request.reject(failure);
      return;
    }
    this.setConnectionStatus({ state: "reconnecting", message: reason.message });
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, MAX_RECONNECT_DELAY_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.opened && this.connection == null) this.attach();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer == null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private setConnectionStatus(status: ConnectionStatus): void {
    this.connectionStatus = status;
    this.notify();
  }

  /**
   * Send a request to the host, its arguments made safe for the wire first.
   * What repeats a request is decided by `sendRequest`, which the page's
   * client narrows and a coding agent's does not.
   */
  protected request<Name extends RequestName>(
    name: Name,
    ...args: Parameters<HostApi[Name]>
  ): Promise<Result<Name>> {
    let sent: unknown[];
    try {
      sent = wireArguments(name, args);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.sendRequest(name, sent);
  }

  /** Send a request as `request` does; `onSent` hears the share of it that has left the page, as a long one goes. */
  protected requestSending<Name extends RequestName>(
    name: Name,
    onSent: ((fraction: number) => void) | undefined,
    ...args: Parameters<HostApi[Name]>
  ): Promise<Result<Name>> {
    let sent: unknown[];
    try {
      sent = wireArguments(name, args);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.sendRequest(name, sent, onSent);
  }

  /** Why this client refuses `name` now, or null to send it. */
  protected refusalFor(_name: RequestName): Error | null {
    return null;
  }

  protected sendRequest<Name extends RequestName>(
    name: Name,
    sent: unknown[],
    onSent?: (fraction: number) => void,
  ): Promise<Result<Name>> {
    const message: RequestMessage = {
      type: "request",
      id: (this.nextRequestId += 1),
      name,
      args: sent,
    };
    if (this.connectionStatus.state === "failed") {
      return Promise.reject(new UserFacingError(this.connectionStatus.message));
    }
    const refusal = this.refusalFor(name);
    if (refusal != null) return Promise.reject(refusal);
    return new Promise<Result<Name>>((resolve, reject) => {
      const request: QueuedRequest = {
        message,
        resolve: resolve as (value: unknown) => void,
        reject,
        onSent,
      };
      if (this.connection == null || this.connectionStatus.state !== "open") {
        this.queued.push(request);
      } else {
        this.send(this.connection.link, request);
      }
    });
  }

  private send(connection: ClientConnection, request: QueuedRequest): void {
    const { message, resolve, reject, onSent } = request;
    this.pending.set(message.id, { resolve, reject });
    try {
      connection.send(message, onSent == null ? undefined : (fraction) => {
        if (this.pending.has(message.id)) onSent(fraction);
      });
    } catch (error) {
      this.pending.delete(message.id);
      reject(error);
    }
  }

  private receive(message: HostMessage): void {
    if (message.type === "response") {
      this.settle(message);
      return;
    }
    this.applyEvent(message.event);
  }

  private settle(response: ResponseMessage): void {
    const request = this.pending.get(response.id);
    if (request == null) return;
    this.pending.delete(response.id);
    if (response.ok) request.resolve(response.value);
    else request.reject(errorFromWire(response.error));
  }

  /**
   * Take an event from the host. The store's events are left to a client that
   * holds it; this one hears that the project moved and nothing more.
   */
  protected applyEvent(event: HostEvent): void {
    switch (event.type) {
      case "host":
        this.hostInfo = event.info;
        this.notify();
        return;
      case "session":
        this.notify();
        return;
      case "agents":
      case "agent-notice":
        this.agents.receive(event);
        return;
    }
  }
}

/**
 * A replica of the project a host serves. It shows the host's session and
 * store and never changes them itself: root store actions called on the
 * replica are forwarded and return a promise that settles once the host has
 * applied them and the replica has caught up; session operations are
 * requests with the same guarantee. A request made while
 * disconnected waits for the connection, so callers never depend on when
 * the connection opens.
 */
export class ProjectClient extends HostClient {
  readonly persistence: ClientPersistence;

  /** The last request made, by its name and arguments, while it waits for its answer. */
  private lastRequest: { key: string; answer: Promise<unknown> } | null = null;
  private view: SessionView;
  /** Each thread's cascade, the rules the replica follows for it, and the spec owner's actions on cascades. */
  readonly cascades: CascadesClient;
  /** The threads waiting for an agent, the spec owner's actions on them, and their confirmations. */
  readonly delegation: DelegationClient;
  /** The files messages name, which this client reaches itself, not through the host. */
  private readonly files: PageFiles;
  /** The uploads of the files this page adds to thread messages. */
  readonly uploads: PageUploads;
  /** The files of thread messages this page shows and adds. */
  readonly messageFiles: MessageFiles;
  private replica: ProjectStore;
  /** The earlier state shown in place of the project now; null while the project now is shown. */
  private preview: Preview | null = null;
  /** Counts the opens and closes of a preview, so only the latest one's reply shows. */
  private previewRequest = 0;
  /** Where the store actions forwarded now move the spec owner's focus, and where the host answers that each moved it. */
  private focusMove: { move: SignatureFocusMove; movedTo: Promise<FocusPlace | null>[] } | null = null;
  /** Whom the thread of a message the spec owner sends now is assigned to. */
  private assignTo: AssignTarget | null = null;
  /** What `getPreview` hands out, the same object until the preview changes. */
  private shownPreview: ShownPreview | null = null;
  /** How many requests are bringing another state of the project to the page. */
  private bringingCount = 0;
  private snapshot: ShownSnapshot;
  /** The module or the product level this page asked to look at; null until it asks. */
  private askedScope: string | null = null;
  private applyingLocally = false;

  /**
   * The project whose link this client connects to, for a host that serves
   * each project at a link of its own; null for the project list's link.
   */
  private readonly linked: { projectId: string | null };
  /** Going back to the project list, while the host has not answered yet: the list's link waits for it. */
  private leaving: Promise<unknown> | null = null;
  /** The name of the project at the link this client connects to, as the host last showed it. */
  private linkedName: string | null = null;
  /** The project whose link the host stopped serving, as it was deleted: shown as one that could not be opened until another is opened or the list is shown. */
  private removed: ProjectIdentity | null = null;

  /**
   * `connect` makes a link to the host, to the link of the project it is
   * given, or the project list's for null; a host that serves all its
   * projects at one link reads nothing of it. With `tryAgain` the link opens
   * the project of a stopped server again. `linkedProject` is the project
   * the page opens on, such as the one its address names. `files` are the
   * host's files, for a client that shows, exports or imports them.
   */
  constructor(
    connect: (projectId: string | null, options: { tryAgain: boolean }) => ClientConnection,
    options: { timeZone?: string; linkedProject?: string | null; files?: PageFiles } = {},
  ) {
    const linked = { projectId: options.linkedProject ?? null };
    super((asked) => connect(linked.projectId, asked), options);
    this.linked = linked;
    this.files = options.files ?? UNREACHED_FILES;
    this.uploads = new PageUploads(this.files, () => this.view.activeProject?.id ?? null);
    this.messageFiles = new MessageFiles(this.files, this.uploads, this.openProjectId);
    this.cascades = new CascadesClient(
      ((name: keyof CascadesHostApi, ...args: unknown[]) => this.request(name, ...(args as never))) as CascadesRequest,
      () => this.notify(),
    );
    this.delegation = new DelegationClient(
      ((name: keyof DelegationHostApi, ...args: unknown[]) => this.request(name, ...(args as never))) as DelegationRequest,
      () => this.notify(),
    );
    // Archiving an agent is confirmed as every action concerning threads agents have is.
    this.agents.setGate(this.delegation.confirmed);
    // Parking and unparking threads agents have are confirmed so too.
    this.cascades.setGate(this.delegation.confirmed);
    this.replica = this.createReplica({ ...blankProjectState(), arrangement: [] }, () => Promise.reject(new UserFacingError(NOT_OPEN_REFUSAL)));
    this.view = { status: "idle", activeProject: null, persistenceError: null, outsideChange: null };
    this.snapshot = snapshotFrom(this.view, this.replica, null);
    this.persistence = this.remotePersistence();
  }

  /** The open project's id; throws while none is open. */
  private readonly openProjectId = (): string => {
    const projectId = this.view.activeProject?.id;
    if (projectId == null) throw new UserFacingError(NOT_OPEN_REFUSAL);
    return projectId;
  };

  /** What the page shows: the host's session and the replica, with the preview in place of the project while one is open. */
  getSnapshot = (): ShownSnapshot => this.snapshot;

  /** On a host that serves each project at a link of its own, the project is opened at its link. */
  selectProject = (
    id: string,
    name: string,
    options?: { overviewSeed?: string },
  ): Promise<void> => {
    this.forgetRemoved();
    this.linkTo(id);
    return this.request("selectProject", id, name, options);
  };

  /** On a host that serves each project at a link of its own, the page then moves to the project list's link. */
  backToProjects = (): Promise<void> => {
    this.forgetRemoved();
    const answer = this.request("backToProjects");
    if (this.hostInfo.projectLinks != null) {
      const leaving = answer.catch(() => undefined);
      this.leaving = leaving;
      void leaving.then(() => {
        if (this.leaving !== leaving) return;
        this.leaving = null;
        this.linkTo(null);
      });
    }
    return answer;
  };

  /**
   * Make the project list the one this client reaches, before it is read:
   * on a host that serves each project at a link of its own, the list is at
   * the link that names none, which the page moves to once going back to
   * the list, when it is under way, is answered.
   */
  showProjects = async (): Promise<void> => {
    if (this.leaving != null) await this.leaving;
    this.forgetRemoved();
    this.linkTo(null);
  };

  /** Connect to a project's link, or to the project list's for null, when the host serves each at a link of its own and this client is elsewhere. */
  private linkTo(projectId: string | null): void {
    if (this.hostInfo.projectLinks == null || this.linked.projectId === projectId) return;
    this.linked.projectId = projectId;
    this.linkedName = null;
    this.relink();
  }

  /** A project's link the host no longer serves leaves the page at the project list's link, which tells it the project is gone. */
  protected override linkMissing(): boolean {
    const projectId = this.linked.projectId;
    if (projectId == null) return false;
    this.removed = { id: projectId, name: this.linkedName ?? "This project" };
    this.linked.projectId = null;
    this.linkedName = null;
    this.relink();
    this.view = this.shownView(this.view);
    this.publishSnapshot();
    return true;
  }

  /** Stop showing the deleted project, showing what the host shows: no project open. */
  private forgetRemoved(): void {
    if (this.removed == null) return;
    this.removed = null;
    if (this.view.status !== "failed") return;
    this.view = { ...this.view, status: "idle", activeProject: null, persistenceError: null, outsideChange: null };
    this.publishSnapshot();
  }

  /** The session as the page shows it: with no project open after its link went missing, the deleted project, as one that could not be opened. */
  private shownView(view: SessionView): SessionView {
    const removed = this.removed;
    if (removed == null || view.status !== "idle") return view;
    return { ...view, status: "failed", activeProject: removed, persistenceError: "It was deleted.", outsideChange: null };
  }

  clearPersistenceError = (): Promise<void> =>
    this.request("clearPersistenceError");

  enableModules = (name: string): Promise<void> =>
    this.request("enableModules", name);

  /** Resolves with the id of the module added. */
  addModule = (name: string): Promise<string> => this.request("addModule", name);

  /**
   * Look at a visible module, or at the product level by `PRODUCT_LEVEL_ID`
   * while modules are enabled, in what this page shows, the project now or a
   * preview; false for an id that names neither there. Only this page looks
   * at it: the host and other pages are not told.
   */
  switchModule = (id: string): boolean => {
    const shown = (this.preview?.store ?? this.replica).openableScope(id);
    if (shown == null) return false;
    this.askedScope = id;
    if (shown !== this.snapshot.shown) this.publishSnapshot();
    return true;
  };

  archiveModule = (id: string): Promise<void> =>
    this.carryOut("archive the module", (confirmed) => this.request("archiveModule", id, confirmed));

  bringBackModule = (id: string): Promise<void> =>
    this.carryOut("bring back the module", (confirmed) => this.request("bringBackModule", id, confirmed));

  renameModule = (id: string, name: string): Promise<void> =>
    this.request("renameModule", id, name);

  moveModule = (id: string, place: number): Promise<void> =>
    this.request("moveModule", id, place);

  renameProject = (name: string): Promise<void> =>
    this.request("renameProject", name);

  renameListedProject = (projectId: string, name: string): Promise<void> =>
    this.request("renameListedProject", projectId, name);

  createProject = (name: string): Promise<ProjectIdentity> => this.request("createProject", name);

  /** The files the import holds follow once the project they go to is there; one that cannot be stored takes the project back. */
  importNewProject = async (
    text: string,
    fileName: string,
    name?: string,
    onProgress?: (progress: ImportProgress) => void,
  ): Promise<ProjectIdentity> => {
    const exported = await exportApart(text, fileName);
    const attachmentsSent = exported.files.size === 0 ? null : 0;
    onProgress?.({ fileSent: 0, built: false, attachmentsSent });
    const project = await this.requestSending(
      "importNewProject",
      (fileSent) => onProgress?.({ fileSent, built: false, attachmentsSent }),
      exported.text,
      fileName,
      name,
    );
    onProgress?.({ fileSent: 1, built: true, attachmentsSent });
    try {
      await this.storeFiles(project.id, exported, (sent) => onProgress?.({ fileSent: 1, built: true, attachmentsSent: sent }));
    } catch (error) {
      await this.deleteProject(project.id).catch((deletionError: unknown) => {
        console.error("The project imported without its attachments could not be deleted.", deletionError);
        throw new UserFacingError(`“${project.name}” was imported without all of its attachments. To add them, open it and import ${fileName} in its place.`, error);
      });
      throw new UserFacingError(attachmentsNotImported(fileName), error);
    }
    return project;
  };

  /**
   * Store every file an export holds; rejects once every one is stored or
   * failed, so none is stored after. `onSent` hears the share of them that
   * has left the page.
   */
  private async storeFiles(projectId: string, { files }: ExportApart, onSent?: (fraction: number) => void): Promise<void> {
    const size = [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0);
    const sent = new Map<string, number>();
    const stored = await Promise.allSettled(
      [...files].map(([address, bytes]) =>
        this.files.write(projectId, address, bytes, (fraction) => {
          sent.set(address, fraction * bytes.length);
          onSent?.([...sent.values()].reduce((sum, each) => sum + each, 0) / size);
        }),
      ),
    );
    const failed = stored.find((outcome) => outcome.status === "rejected");
    if (failed != null) throw failed.reason;
  }

  takeOverProject = (): Promise<void> => this.request("takeOverProject");

  importProjectFile = async (text: string, fileName: string): Promise<void> => {
    const projectId = this.openProjectId();
    const exported = await exportApart(text, fileName);
    await this.storeFiles(projectId, exported).catch((error: unknown) => {
      throw new UserFacingError(attachmentsNotImported(fileName), error);
    });
    return this.delegation.confirmed("import the project", (confirmed) => this.request("importProjectFile", exported.text, fileName, confirmed));
  };

  exportProject = async (options: ExportOptions, restorePointId?: string): Promise<string> => {
    const projectId = this.view.activeProject?.id;
    const text = await this.request("exportProject", options, restorePointId);
    return exportWithFiles(text, async (address) => {
      try {
        return projectId == null ? null : await this.files.read(projectId, address);
      } catch (error) {
        throw new UserFacingError("Nothing was exported, as the project's attachments could not be read. Try again, or reload the page.", error);
      }
    });
  };

  openChangedProject = (): Promise<void> =>
    this.delegation.confirmed("open the changed project", (confirmed) => this.request("openChangedProject", confirmed));

  keepShownProject = (): Promise<void> => this.request("keepShownProject");

  leaveProjectRemoved = (): Promise<void> => this.request("leaveProjectRemoved");

  /** Resolves to where the focus goes, or null to leave it where it is. */
  undo = async (): Promise<FocusPlace | null> => this.cascades.placeOfFocus(await this.move("undo", { kind: "undo", step: null }, (request) => this.request("undo", request)));

  redo = async (): Promise<FocusPlace | null> => this.cascades.placeOfFocus(await this.move("redo", { kind: "redo", step: null }, (request) => this.request("redo", request)));

  /** Carry out a move in the history, `name` as a confirmation names it, once the spec owner confirms what it concerns; `action` is the same move, for the host to say what it concerns while they are asked. */
  private move<Value>(name: string, action: HistoryAction, send: (request: MoveRequest) => Promise<Value>): Promise<Value> {
    const { goneThrough } = this.cascades;
    return this.delegation.confirmed(
      name,
      (confirmed, asked) => this.cascades.sendMove(confirmed, () => send({ goneThrough, confirmed, asked })),
      {
        check: (asked) => this.request("checkMove", action, { goneThrough, asked }),
        whenMoved: (listener) => {
          const step = () => (this.view.status === "ready" ? this.view.history.currentStep : null);
          let at = step();
          return this.subscribe(() => {
            const now = step();
            if (now === at) return;
            at = now;
            listener();
          });
        },
      },
    );
  }

  listSteps = (): Promise<ListedSteps> => this.request("listSteps");

  goTo = (target: StepListTarget): Promise<void> =>
    this.bringing(this.move("go to that step", { kind: "go to", target }, (request) => this.request("goTo", target, request)));

  listRestorePoints = (): Promise<ListedRestorePoint[]> => this.request("listRestorePoints");

  differenceFromNow = (target: PreviewTarget): Promise<StateDifference> => this.request("differenceFromNow", target);

  /** An item's history, read from the host, since the page's copy of the project holds no item's versions. */
  itemHistory = (scopeId: string, itemId: string): Promise<ItemHistory | null> => this.request("itemHistory", scopeId, itemId);

  /** Where the spec owner's focus is now; a preview's focus is not the project's, so it is not reported. */
  reportFocus = (place: FocusPlace | null): void => {
    if (this.preview != null) return;
    this.request("reportFocus", place).catch((error: unknown) => console.error("Could not report the focus.", error));
  };

  /**
   * Run a store action that sends `move` with it, as where it moves the spec
   * owner's focus. Resolves, once the action is done, to the unit the host
   * moved the focus to, the one the step records; null for none.
   */
  withFocusMove = async (move: SignatureFocusMove, run: () => unknown): Promise<string | null> => {
    const previous = this.focusMove;
    const collected = { move, movedTo: [] as Promise<FocusPlace | null>[] };
    this.focusMove = collected;
    let done: unknown;
    try {
      done = run();
    } finally {
      this.focusMove = previous;
    }
    await done;
    const moves = await Promise.all(collected.movedTo);
    return moves.findLast((place) => place != null)?.unitId ?? null;
  };

  /**
   * Run `run`, assigning the thread of each message of the spec
   * owner's it sends to `to`, in the same act as sending it; to none for null.
   */
  withAssignment = <Value>(to: AssignTarget | null, run: () => Value): Value => {
    const previous = this.assignTo;
    this.assignTo = to;
    try {
      return run();
    } finally {
      this.assignTo = previous;
    }
  };

  /** The earlier state shown in place of the project now; notified through `subscribe`. */
  getPreview = (): ShownPreview | null => this.shownPreview;

  /** Whether another state of the project is on its way to the page; notified through `subscribe`. */
  getBringingState = (): boolean => this.bringingCount > 0;

  /** `answer`, counted as bringing another state of the project to the page until it settles. */
  private bringing<Value>(answer: Promise<Value>): Promise<Value> {
    const settled = () => {
      this.bringingCount -= 1;
      this.notify();
    };
    this.bringingCount += 1;
    this.notify();
    answer.then(settled, settled);
    return answer;
  }

  /**
   * Show an earlier state in place of the project now, read only, looking at
   * the module looked at now. The project now keeps following its host.
   * Rejects, showing the project now, when the state is no longer kept.
   */
  openPreview = async (target: PreviewTarget): Promise<void> => {
    const request = ++this.previewRequest;
    try {
      const { state, difference } = await this.bringing(this.request("preview", target));
      // A later open or close wins over this one.
      if (request !== this.previewRequest) return;
      this.showPreview(target, this.receivedPreviewState(state), difference);
    } catch (error) {
      if (request !== this.previewRequest) return;
      this.closePreview();
      throw error;
    }
  };

  /** Show the project now again, and drop the reply of any open still under way. */
  closePreview = (): void => {
    this.previewRequest += 1;
    if (this.preview == null) return;
    this.preview = null;
    this.shownPreview = null;
    this.publishSnapshot();
  };

  /** The model of a module, or of the product level by `PRODUCT_LEVEL_ID`, of what the client shows, the shown one included; null for one it holds none of. */
  moduleStore = (scopeId: string): Store | null => (this.preview?.store ?? this.replica).scopeWithId(scopeId);

  /** The model of a module, or of the product level by `PRODUCT_LEVEL_ID`, of the project now, whether or not a preview is shown in its place; null for one it holds none of. */
  moduleStoreNow = (scopeId: string): Store | null => this.replica.scopeWithId(scopeId);

  makeRestorePoint = (name: string): Promise<void> => this.request("makeRestorePoint", name);

  restoreToRestorePoint = (restorePointId: string): Promise<void> =>
    this.bringing(this.move("restore the restore point", { kind: "restore", restorePointId }, (request) => this.request("restoreToRestorePoint", restorePointId, request)));

  pinRestorePoint = (restorePointId: string): Promise<void> => this.request("pinRestorePoint", restorePointId);

  unpinRestorePoint = (restorePointId: string): Promise<void> => this.request("unpinRestorePoint", restorePointId);

  deleteRestorePoint = (restorePointId: string): Promise<void> => this.request("deleteRestorePoint", restorePointId);

  deleteProject = (projectId: string, options?: DeleteOptions): Promise<void> => this.request("deleteProject", projectId, options);

  /**
   * Send a request to the host. One that repeats the last request made while
   * that one waits for its answer, such as a second click of the same
   * button, is the same intent: it shares that answer and is not sent again.
   * Undo and redo are sent each time. A coding agent's client narrows nothing
   * here: two identical calls it sends are two calls.
   */
  protected override sendRequest<Name extends RequestName>(
    name: Name,
    sent: unknown[],
    onSent?: (fraction: number) => void,
  ): Promise<Result<Name>> {
    if (REPEATED_AS_MEANT.has(name)) {
      this.lastRequest = null;
      return super.sendRequest(name, sent, onSent);
    }
    const key = JSON.stringify([name, sent]);
    if (this.lastRequest?.key === key) return this.lastRequest.answer as Promise<Result<Name>>;
    const answer = super.sendRequest(name, sent, onSent);
    const last = { key, answer };
    this.lastRequest = last;
    const forget = () => {
      if (this.lastRequest === last) this.lastRequest = null;
    };
    answer.then(forget, forget);
    return answer;
  }

  /** A preview shows an earlier state, so the project now is not changed while one is open. */
  protected override refusalFor(name: RequestName): Error | null {
    return this.preview != null && REFUSED_DURING_PREVIEW.has(name) ? new UserFacingError(PREVIEW_REFUSAL) : null;
  }

  /** Carry out a change of the spec owner's, once they confirm what it concerns; when it is refused for the threads whose Holds it reached, the page offers to park them. */
  private async carryOut<Value>(action: string, send: (confirmed?: string[]) => Promise<Value>): Promise<Value> {
    try {
      return await this.delegation.confirmed(action, send);
    } catch (error) {
      if (error instanceof HoldsReachedError) this.cascades.offerToPark(error.threads);
      throw error;
    }
  }

  /** Forward a root action called on the replica showing store image `store`. */
  private forwardAction(
    store: string,
    call: RootActionCall,
  ): Promise<unknown> {
    let args: unknown[];
    let uploaded: Promise<void> | null;
    try {
      args = wireArguments(call.name, call.args);
      uploaded = this.messageFiles.uploadNamedIn(args);
    } catch (error) {
      return Promise.reject(error);
    }
    const focusMove = this.focusMove?.move;
    const assignTo = this.assignTo;
    const address = addressOf(call.context);
    const send = () =>
      this.carryOut(storeActionName(call.name), (confirmed) =>
        this.request("runStoreAction", {
          store,
          address,
          name: call.name,
          args,
          ...(focusMove == null ? {} : { focusMove }),
          ...(assignTo == null ? {} : { assignTo }),
          ...(confirmed == null ? {} : { confirmed }),
        }),
      );
    // The files a message names are stored before it.
    const outcome = uploaded == null ? send() : uploaded.then(send);
    this.focusMove?.movedTo.push(outcome.then(({ focusMovedTo }) => focusMovedTo));
    return outcome.then(({ result }) => result);
  }

  private remotePersistence(): ClientPersistence {
    const adapter: Record<string, Record<string, (...args: unknown[]) => unknown>> = {};
    for (const [group, methods] of Object.entries(PERSISTENCE_METHODS)) {
      const calls: Record<string, (...args: unknown[]) => unknown> = {};
      for (const method of Object.keys(methods)) {
        calls[method] = (...args: unknown[]) => {
          let sent: unknown[];
          try {
            sent = wireArguments(`${group}.${method}`, args);
          } catch (error) {
            return Promise.reject(error);
          }
          const call: PersistenceCall = {
            group: group as PersistenceCall["group"],
            method,
            args: sent,
          };
          return this.request("runPersistence", call);
        };
      }
      adapter[group] = calls;
    }
    // The host describes its storage when the connection opens.
    Object.defineProperty(adapter, "traits", {
      enumerable: true,
      get: () => this.hostInfo.storage,
    });
    return adapter as unknown as ClientPersistence;
  }

  /** Run replica-side bookkeeping that must not be forwarded to the host. */
  private local(change: () => void): void {
    const previous = this.applyingLocally;
    this.applyingLocally = true;
    try {
      change();
    } finally {
      this.applyingLocally = previous;
    }
  }

  /** An earlier state as sent, each module left out taken from the project now as the client holds it. */
  private receivedPreviewState(sent: SentPreviewState): ProjectState {
    return {
      ...sent,
      modules: receivedModules(sent.modules, (scopeId) => {
        const held = this.replica.modules.find((module) => module.id === scopeId);
        return held == null ? null : moduleContentOf(held.content);
      }),
    };
  }

  /** Show an earlier state, its modules arranged as they are now. */
  private showPreview(target: PreviewTarget, state: ProjectState, difference: StateDifference): void {
    const store = createProjectStore(state, getSnapshot(this.replica).arrangement, { inPreview: true });
    addMiddleware(
      store,
      (call, next, abort) => {
        if (this.applyingLocally) next(call);
        else abort(Promise.reject(new UserFacingError(PREVIEW_REFUSAL)));
      },
      false,
    );
    const kept = this.preview;
    this.preview = { target, difference, store };
    if (kept?.target !== target || kept.difference !== difference) this.shownPreview = { target, difference };
    this.publishSnapshot();
  }

  /** Work out what the client shows, an earlier state in place of the project now while one is previewed, and tell every listener. */
  private publishSnapshot(): void {
    const { preview } = this;
    this.snapshot = snapshotFrom(this.view, preview != null && this.view.status === "ready" ? preview.store : this.replica, this.askedScope);
    this.notify();
  }

  /** A replica of a project store image, whose root actions `act` takes, as the host's or as refused for the blank replica before any image arrives. */
  private createReplica(snapshot: unknown, act: (call: RootActionCall) => Promise<unknown>): ProjectStore {
    const { arrangement, ...state } = snapshot as ProjectState & { arrangement: readonly string[] };
    const replica = createProjectStore(state, arrangement, { threadRules: this.cascades.threadRules });
    addMiddleware(
      replica,
      (call, next, abort) => {
        if (this.applyingLocally) {
          next(call);
          return;
        }
        abort(act(call));
      },
      // Lifecycle hooks run on the replica itself and are never forwarded.
      false,
    );
    return replica;
  }

  protected override applyEvent(event: HostEvent): void {
    switch (event.type) {
      case "session":
        this.applySession(event);
        return;
      case "store-update":
        this.applyUpdate(event.update);
        return;
      case "cascades":
        this.cascades.receive(event);
        return;
      case "delegation":
        this.delegation.receive(event);
        return;
      default:
        super.applyEvent(event);
    }
  }

  private applySession(event: Extract<HostEvent, { type: "session" }>): void {
    if (event.store != null) {
      const { id, snapshot } = event.store;
      this.replica = this.createReplica(snapshot, (call) => this.forwardAction(id, call));
    }
    // An event holds copies; a part left as it was stays the one held, so what reads it sees no change.
    const previousHistory = this.view.status === "ready" ? this.view.history : null;
    const previousProject = this.view.activeProject?.id ?? null;
    this.view = this.shownView(sharedWith(this.view, event.session));
    // What the page looked at in another project names nothing in this one.
    if ((this.view.activeProject?.id ?? null) !== previousProject) this.askedScope = null;
    if (this.linked.projectId != null && this.view.activeProject?.id === this.linked.projectId) this.linkedName = this.view.activeProject.name;
    const preview = this.preview;
    if (this.view.status !== "ready") {
      // A preview is of the open project's history, so it ends when no project is open.
      this.preview = null;
      this.shownPreview = null;
    } else if (
      preview != null &&
      (this.view.history.currentStep !== previousHistory?.currentStep || this.view.history.restorePoints !== previousHistory.restorePoints)
    ) {
      // The project now moved, or the restore points changed: what the preview marks is read again, and a state no longer kept ends it.
      this.bringing(this.request("preview", preview.target)).then(
        ({ state, difference }) => {
          if (this.preview?.target === preview.target) this.showPreview(preview.target, this.receivedPreviewState(state), difference);
        },
        () => {
          if (this.preview?.target === preview.target) this.closePreview();
        },
      );
    }
    this.publishSnapshot();
  }

  /** Apply one host update whole, so store observers see it at once. */
  private applyUpdate(update: StoreUpdate): void {
    const replica = this.replica;
    runInAction(() => {
      this.local(() => {
        if (update.patches.length > 0) applyPatch(replica, update.patches);
      });
    });
    // What the page looked at can no longer show, as when undo took its module away: it shows the first listed module, in the same render.
    if (this.preview == null && this.snapshot.store === replica && replica.openableScope(this.snapshot.shownId) !== this.snapshot.shown) this.publishSnapshot();
  }
}
