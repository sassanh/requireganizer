import { runInAction } from "mobx";
import {
  addMiddleware,
  applyPatch,
  type IAnyStateTreeNode,
} from "mobx-state-tree";

import { AgentsClient, type AgentsHostApi, type AgentsRequest } from "agents";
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
  type SentRegistry,
  type SessionView,
  type StoreUpdate,
  type WireError,
  wireArguments,
} from "connection";
import { type AssignTarget, ConfirmationNeededError, DelegationClient, type DelegationHostApi, type DelegationRequest, storeActionName } from "delegation";
import type { FocusPlace, ListedRestorePoint, ListedSteps, PreviewTarget, StateDifference, StepListTarget } from "history";
import { UserFacingError } from "lib/errors";
import type { ProjectIdentity } from "lib/projectStorage";
import { contentWithId, createStoreOf, listedModules, openableContentWithId, SiblingModuleStores } from "modules";
import type { ProjectSessionSnapshot } from "project-session";
import { type ExportOptions, type ModuleContent, moduleContentOf, type ModuleRegistry, type ModuleState, type ProjectState, sharedWith } from "storage";
import type { ClientPersistence } from "storage/persistence";
import type { Store } from "store";
import type { SignatureFocusMove } from "workflow";

type Result<Name extends RequestName> = Awaited<ReturnType<HostApi[Name]>>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

interface QueuedRequest extends PendingRequest {
  message: RequestMessage;
}

/** The first wait before connecting again after a lost connection; it doubles up to the maximum. */
const FIRST_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 8000;

function errorFromWire(error: WireError): Error {
  if (error.confirmation != null) return new ConfirmationNeededError(error.confirmation.threads, error.confirmation.notes);
  if (error.name === "UserFacingError") return new UserFacingError(error.message);
  const rebuilt = new Error(error.message);
  rebuilt.name = error.name;
  return rebuilt;
}

/**
 * Whether the client reaches its host. A lost connection is retried; a
 * failed one cannot be, and every request fails with its message.
 */
export type ConnectionStatus =
  | { state: "connecting" }
  | { state: "open" }
  | { state: "reconnecting"; message: string }
  | { state: "failed"; message: string };

/** The registry a sent one describes, with left-out contents taken from the one held before. */
/** Modules as sent, each left out content taken from what the client holds, `heldContent`. */
function receivedModules(sent: readonly SentModuleEntry[], heldContent: (moduleId: string) => ModuleContent | null): ModuleState[] {
  return sent.map((entry): ModuleState => {
    if (entry.content != null) return { ...entry, content: entry.content };
    const content = heldContent(entry.id);
    if (content == null) {
      throw new Error(`The project host left out module ${entry.id}, which this client never received.`);
    }
    return { ...entry, content };
  });
}

function receivedRegistry(
  sent: SentRegistry | null,
  held: ModuleRegistry | null,
): ModuleRegistry | null {
  if (sent == null) return null;
  const productLevel = sent.productLevel ?? held?.productLevel;
  if (productLevel == null) throw new Error("The project host left out the product level, which this client never received.");
  return {
    ...sent,
    productLevel,
    modules: receivedModules(sent.modules, (moduleId) => held?.modules.find((module) => module.id === moduleId)?.content ?? null),
  };
}

function snapshotFrom(
  view: SessionView,
  registry: ModuleRegistry | null,
  store: Store,
): ProjectSessionSnapshot {
  if (view.status !== "ready") return { ...view, registry: null, store };
  if (registry == null) {
    throw new Error("The project host reported a ready project without its modules.");
  }
  return { ...view, registry, store };
}

/** An earlier state of the project a client shows in place of the project now, and how it differs from now. */
export interface ShownPreview {
  target: PreviewTarget;
  difference: StateDifference;
}

/** An earlier state as a client shows it, read only, with the module looked at. */
interface Preview extends ShownPreview {
  state: ProjectState;
  registry: ModuleRegistry;
  store: Store;
  siblingStores: SiblingModuleStores;
}

const PREVIEW_REFUSAL = "This is a preview of an earlier state. Close it to change the project.";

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

/** The requests whose repeat means doing it again, not the same intent; see `ProjectClient.request`. */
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
 * A replica of the project a host serves. It shows the host's session and
 * store and never changes them itself: root store actions called on the
 * replica are forwarded and return a promise that settles once the host has
 * applied them and the replica has caught up; session operations are
 * requests with the same guarantee. A request made while
 * disconnected waits for the connection, so callers never depend on when
 * the connection opens.
 */
export class ProjectClient {
  readonly persistence: ClientPersistence;

  private readonly connect: () => ClientConnection;
  /** The time zone this client reports to every host it connects to; null for a client that has none to report. */
  private readonly timeZone: string | null;
  private connection: { link: ClientConnection; stopListening: () => void } | null = null;
  private opened = false;
  private connectionStatus: ConnectionStatus = { state: "connecting" };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = FIRST_RECONNECT_DELAY_MS;
  /** Sent requests waiting for their answer. */
  private readonly pending = new Map<number, PendingRequest>();
  /** Requests made before a connection opened; sent in order once one has. */
  private readonly queued: QueuedRequest[] = [];
  /** The last request made, by its name and arguments, while it waits for its answer. */
  private lastRequest: { key: string; answer: Promise<unknown> } | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly siblingStores = new SiblingModuleStores();

  private nextRequestId = 0;
  private view: SessionView = {
    status: "idle",
    activeProject: null,
    persistenceError: null,
    outsideChange: null,
  };
  private hostInfo: HostInfo = {
    storage: { singleProject: false, name: "storage" },
  };
  /** The agents and templates, and the coding agent this client is when it is one. */
  readonly agents = new AgentsClient(
    ((name: keyof AgentsHostApi, ...args: unknown[]) => this.request(name, ...(args as never))) as AgentsRequest,
    () => {
      for (const listener of this.listeners) listener();
    },
  );
  /** The threads waiting for an agent, the spec owner's actions on them, and their confirmations. */
  readonly delegation = new DelegationClient(
    ((name: keyof DelegationHostApi, ...args: unknown[]) => this.request(name, ...(args as never))) as DelegationRequest,
    () => {
      for (const listener of this.listeners) listener();
    },
  );
  private registry: ModuleRegistry | null = null;
  private replica: Store;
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
  private snapshot: ProjectSessionSnapshot;
  private applyingLocally = false;

  constructor(connect: () => ClientConnection, options: { timeZone?: string } = {}) {
    this.connect = connect;
    this.timeZone = options.timeZone ?? null;
    // Archiving an agent is confirmed as every action concerning threads agents have is.
    this.agents.setGate(this.delegation.confirmed);
    // Until the host's first event arrives, actions on this blank replica
    // name a store the host never shows, so they are refused.
    this.replica = this.createReplica("", {});
    this.snapshot = snapshotFrom(this.view, this.registry, this.replica);
    this.persistence = this.remotePersistence();
  }

  /**
   * Connect to the host and send the requests made meanwhile. The host
   * answers with its current session and store, which replace whatever this
   * replica showed before. A connection the host side loses is opened again
   * until it opens or fails for good. Returns the disconnect.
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

  private attach(): void {
    let link: ClientConnection;
    try {
      link = this.connect();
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

  private linkClosed(reason: LinkClosed): void {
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
    for (const listener of this.listeners) listener();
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

  /** What the host reported about itself; notified through `subscribe`. */
  getHostInfo = (): HostInfo => this.hostInfo;


  selectProject = (
    id: string,
    name: string,
    options?: { overviewSeed?: string },
  ): Promise<void> => this.request("selectProject", id, name, options);

  backToProjects = (): Promise<void> => this.request("backToProjects");

  clearPersistenceError = (): Promise<void> =>
    this.request("clearPersistenceError");

  enableModules = (name: string): Promise<void> =>
    this.request("enableModules", name);

  addModule = (name: string): Promise<void> => this.request("addModule", name);

  /** While a preview is shown, the module or the product level looked at changes in the preview alone. */
  switchModule = (id: string): Promise<boolean> => {
    const preview = this.preview;
    if (preview == null) return this.request("switchModule", id);
    const openable = openableContentWithId(preview.state, id) != null;
    if (openable) this.showPreview(preview.target, preview.state, preview.difference, id);
    return Promise.resolve(openable);
  };

  archiveModule = (id: string): Promise<void> =>
    this.request("archiveModule", id);

  bringBackModule = (id: string): Promise<void> =>
    this.request("bringBackModule", id);

  renameModule = (id: string, name: string): Promise<void> =>
    this.request("renameModule", id, name);

  moveModule = (id: string, place: number): Promise<void> =>
    this.request("moveModule", id, place);

  renameProject = (name: string): Promise<void> =>
    this.request("renameProject", name);

  createProject = (name: string): Promise<ProjectIdentity> => this.request("createProject", name);

  importNewProject = (text: string, fileName: string): Promise<ProjectIdentity> =>
    this.request("importNewProject", text, fileName);

  takeOverProject = (): Promise<void> => this.request("takeOverProject");

  importProjectFile = (text: string, fileName: string): Promise<void> =>
    this.delegation.confirmed("import the project", (confirmed) => this.request("importProjectFile", text, fileName, confirmed));

  exportProject = (options: ExportOptions, restorePointId?: string): Promise<string> =>
    this.request("exportProject", options, restorePointId);

  openChangedProject = (): Promise<void> =>
    this.delegation.confirmed("open the changed project", (confirmed) => this.request("openChangedProject", confirmed));

  keepShownProject = (): Promise<void> => this.request("keepShownProject");

  leaveProjectRemoved = (): Promise<void> => this.request("leaveProjectRemoved");

  /** Resolves to where the focus goes, or null to leave it where it is. */
  undo = (): Promise<FocusPlace | null> => this.delegation.confirmed("undo", (confirmed) => this.request("undo", confirmed));

  redo = (): Promise<FocusPlace | null> => this.delegation.confirmed("redo", (confirmed) => this.request("redo", confirmed));

  listSteps = (): Promise<ListedSteps> => this.request("listSteps");

  goTo = (target: StepListTarget): Promise<void> => this.delegation.confirmed("go to that step", (confirmed) => this.request("goTo", target, confirmed));

  listRestorePoints = (): Promise<ListedRestorePoint[]> => this.request("listRestorePoints");

  differenceFromNow = (target: PreviewTarget): Promise<StateDifference> => this.request("differenceFromNow", target);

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

  dismissOffer = (offerId: string): Promise<void> => this.request("dismissOffer", offerId);

  /** The earlier state shown in place of the project now; notified through `subscribe`. */
  getPreview = (): ShownPreview | null => this.shownPreview;

  /**
   * Show an earlier state in place of the project now, read only, looking at
   * the module looked at now. The project now keeps following its host.
   * Rejects, showing the project now, when the state is no longer kept.
   */
  openPreview = async (target: PreviewTarget): Promise<void> => {
    const request = ++this.previewRequest;
    try {
      const { state, difference } = await this.request("preview", target);
      // A later open or close wins over this one.
      if (request !== this.previewRequest) return;
      this.showPreview(target, this.receivedPreviewState(state), difference, (this.preview?.registry ?? this.registry)?.shownId);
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
  moduleStore = (moduleId: string): Store | null => {
    const registry = this.preview?.registry ?? this.registry;
    if (registry?.shownId === moduleId) return this.preview?.store ?? this.replica;
    return (this.preview?.siblingStores ?? this.siblingStores).storeOf(moduleId);
  };

  makeRestorePoint = (name: string): Promise<void> => this.request("makeRestorePoint", name);

  restoreToRestorePoint = (restorePointId: string): Promise<void> =>
    this.delegation.confirmed("restore the restore point", (confirmed) => this.request("restoreToRestorePoint", restorePointId, confirmed));

  pinRestorePoint = (restorePointId: string): Promise<void> => this.request("pinRestorePoint", restorePointId);

  unpinRestorePoint = (restorePointId: string): Promise<void> => this.request("unpinRestorePoint", restorePointId);

  deleteRestorePoint = (restorePointId: string): Promise<void> => this.request("deleteRestorePoint", restorePointId);

  deleteProject = (projectId: string): Promise<void> => this.request("deleteProject", projectId);


  /**
   * Send a request to the host. One that repeats the last request made while
   * that one waits for its answer, such as a second click of the same
   * button, is the same intent: it shares that answer and is not sent again.
   * Undo and redo are sent each time.
   */
  private request<Name extends RequestName>(
    name: Name,
    ...args: Parameters<HostApi[Name]>
  ): Promise<Result<Name>> {
    let sent: unknown[];
    try {
      sent = wireArguments(name, args);
    } catch (error) {
      return Promise.reject(error);
    }
    if (REPEATED_AS_MEANT.has(name)) {
      this.lastRequest = null;
      return this.sendRequest(name, sent);
    }
    const key = JSON.stringify([name, sent]);
    if (this.lastRequest?.key === key) return this.lastRequest.answer as Promise<Result<Name>>;
    const answer = this.sendRequest(name, sent);
    const last = { key, answer };
    this.lastRequest = last;
    const forget = () => {
      if (this.lastRequest === last) this.lastRequest = null;
    };
    answer.then(forget, forget);
    return answer;
  }

  private sendRequest<Name extends RequestName>(name: Name, sent: unknown[]): Promise<Result<Name>> {
    const message: RequestMessage = {
      type: "request",
      id: (this.nextRequestId += 1),
      name,
      args: sent,
    };
    if (this.connectionStatus.state === "failed") {
      return Promise.reject(new UserFacingError(this.connectionStatus.message));
    }
    if (this.preview != null && REFUSED_DURING_PREVIEW.has(name)) {
      return Promise.reject(new UserFacingError(PREVIEW_REFUSAL));
    }
    return new Promise<Result<Name>>((resolve, reject) => {
      const request: QueuedRequest = {
        message,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (this.connection == null || this.connectionStatus.state !== "open") {
        this.queued.push(request);
      } else {
        this.send(this.connection.link, request);
      }
    });
  }

  private send(connection: ClientConnection, request: QueuedRequest): void {
    const { message, resolve, reject } = request;
    this.pending.set(message.id, { resolve, reject });
    try {
      connection.send(message);
    } catch (error) {
      this.pending.delete(message.id);
      reject(error);
    }
  }

  /** Forward a root action called on the replica showing store image `store`. */
  private forwardAction(
    store: string,
    call: { context: IAnyStateTreeNode; name: string; args: unknown[] },
  ): Promise<unknown> {
    let args: unknown[];
    try {
      args = wireArguments(call.name, call.args);
    } catch (error) {
      return Promise.reject(error);
    }
    const focusMove = this.focusMove?.move;
    const assignTo = this.assignTo;
    const outcome = this.delegation.confirmed(storeActionName(call.name), (confirmed) =>
      this.request("runStoreAction", {
        store,
        address: addressOf(call.context),
        name: call.name,
        args,
        ...(focusMove == null ? {} : { focusMove }),
        ...(assignTo == null ? {} : { assignTo }),
        ...(confirmed == null ? {} : { confirmed }),
      }),
    );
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

  /** An earlier state as sent, each module left out taken from the project now as the client holds it: the shown module from its replica. */
  private receivedPreviewState(sent: SentPreviewState): ProjectState {
    const registry = this.registry;
    return {
      ...sent,
      modules: receivedModules(sent.modules, (moduleId) =>
        moduleId === registry?.shownId ? moduleContentOf(this.replica) : (registry?.modules.find((module) => module.id === moduleId)?.content ?? null),
      ),
    };
  }

  /**
   * Show an earlier state, its modules arranged as they are now, with the
   * product level or one of its modules looked at: the one asked for, or the
   * first module listed.
   */
  private showPreview(target: PreviewTarget, state: ProjectState, difference: StateDifference, shownId: string | undefined): void {
    const arrangement = this.registry?.arrangement ?? [];
    const openable = listedModules({ modules: state.modules, arrangement });
    const asked = shownId == null ? null : contentWithId(state, shownId);
    const shown = asked != null && shownId != null ? { id: shownId, content: asked } : openable[0]!;
    const registry: ModuleRegistry = { ...state, shownId: shown.id, arrangement };
    const store = createStoreOf(shown.id, shown.content, { inPreview: true });
    addMiddleware(
      store,
      (call, next, abort) => {
        if (this.applyingLocally) next(call);
        else abort(Promise.reject(new UserFacingError(PREVIEW_REFUSAL)));
      },
      false,
    );
    const siblingStores = this.preview?.siblingStores ?? new SiblingModuleStores({ inPreview: true });
    this.local(() => siblingStores.applyModuleContext(store, registry));
    const kept = this.preview;
    this.preview = { target, difference, state, registry, store, siblingStores };
    if (kept?.target !== target || kept.difference !== difference) this.shownPreview = { target, difference };
    this.publishSnapshot();
  }

  /** Work out what the client shows, an earlier state in place of the project now while one is previewed, and tell every listener. */
  private publishSnapshot(): void {
    this.snapshot =
      this.preview != null && this.view.status === "ready"
        ? { ...this.view, registry: this.preview.registry, store: this.preview.store }
        : snapshotFrom(this.view, this.registry, this.replica);
    for (const listener of this.listeners) listener();
  }

  /** A replica of the store image `id`, of the product level or a module as the registry shows; the blank one before any image is a module's. */
  private createReplica(id: string, snapshot: unknown): Store {
    const replica = createStoreOf(this.registry?.shownId ?? "", snapshot as ModuleContent);
    addMiddleware(
      replica,
      (call, next, abort) => {
        if (this.applyingLocally) {
          next(call);
          return;
        }
        abort(this.forwardAction(id, call));
      },
      // Lifecycle hooks run on the replica itself and are never forwarded.
      false,
    );
    this.local(() => this.siblingStores.applyModuleContext(replica, this.registry));
    return replica;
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

  private applyEvent(event: HostEvent): void {
    switch (event.type) {
      case "host":
        this.hostInfo = event.info;
        for (const listener of this.listeners) listener();
        return;
      case "session":
        this.applySession(event);
        return;
      case "store-update":
        this.applyUpdate(event.update);
        return;
      case "agents":
      case "agent-notice":
        this.agents.receive(event);
        return;
      case "delegation":
        this.delegation.receive(event);
        return;
    }
  }

  private applySession(event: Extract<HostEvent, { type: "session" }>): void {
    const registryChanged = "registry" in event;
    if (registryChanged) this.registry = receivedRegistry(event.registry ?? null, this.registry);
    if (event.store != null) {
      const { id, snapshot } = event.store;
      this.replica = this.createReplica(id, snapshot);
    } else if (registryChanged) {
      this.local(() => this.siblingStores.applyModuleContext(this.replica, this.registry));
    }
    // An event holds copies; a part left as it was stays the one held, so what reads it sees no change.
    const previousHistory = this.view.status === "ready" ? this.view.history : null;
    this.view = sharedWith(this.view, event.session);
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
      this.request("preview", preview.target).then(
        ({ state, difference }) => {
          if (this.preview?.target === preview.target) this.showPreview(preview.target, this.receivedPreviewState(state), difference, this.preview.registry.shownId);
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
  }
}
