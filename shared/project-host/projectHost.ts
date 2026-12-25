import {
  getSnapshot,
  type IJsonPatch,
  onPatch,
  onSnapshot,
} from "mobx-state-tree";

import { AgentsHost, type SessionsSource, type TemplatesSource } from "agents";
import { CascadesHost, HoldsReachedError } from "cascades";
import {
  type ClientMessage,
  type HostApi,
  type HostEndpoint,
  type HostEvent,
  type HostInfo,
  type HostLink,
  type HostLinkOptions,
  type HostMessage,
  PERSISTENCE_METHODS,
  type PersistenceCall,
  type ProjectLinks,
  type RequestMessage,
  type RequestName,
  resolveAddress,
  type ResponseMessage,
  type StoreActionCall,
  type StoreImage,
  type WireError,
} from "connection";
import { ConfirmationNeededError, DelegationHost, type MoveRequest } from "delegation";
import { DOMAIN_MODEL_AGENT_ADDITION } from "domain-model";
import type { ChangeKind, FocusPlace, HistoryAction } from "history";
import { UserFacingError } from "lib/errors";
import type { ProjectStore } from "modules";
import type { ProjectSession, ProjectSessionSnapshot, StateCheck } from "project-session";
import { sharedWith } from "storage";
import type { StorageTraits } from "storage/persistence";
import type { Store } from "store";
import { newId } from "utilities";

import { pagePatches, withoutItemHistory } from "./withoutItemHistory";

function wireError(error: unknown): WireError {
  if (error instanceof ConfirmationNeededError) return { name: error.name, message: error.message, confirmation: { threads: error.threads, notes: error.notes, asked: error.asked } };
  if (error instanceof HoldsReachedError) return { name: error.name, message: error.message, reached: error.threads };
  if (error instanceof UserFacingError && error.text != null) return { name: error.name, message: error.message, text: error.text.parts };
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

/** Undo or redo as the page asks for it: of the step the spec owner was asked about, once they were. */
function asAsked<Kind extends "undo" | "redo">(kind: Kind, { asked }: MoveRequest): { kind: Kind; step: string | null } {
  return { kind, step: asked?.step ?? null };
}

function hostInfo(storage: StorageTraits, projectLinks: ProjectLinks | null): HostInfo {
  return projectLinks == null ? { storage } : { storage, projectLinks };
}

/**
 * The store actions the page may take, each with the kind of change its
 * step names. The page takes no other: one missing here is refused, so
 * none is recorded under a kind it was not given.
 */
const PAGE_ACTION_KINDS = {
  writeItems: "edit",
  restoreSigned: "edit",
  moveItems: "edit",
  sign: "signature",
  signSet: "signature",
  messageUnit: "thread message",
  openRegisterThread: "thread message",
  replyAsSpecOwner: "thread message",
  resolveThread: "thread resolution",
} as const satisfies { readonly [Name in keyof Store]?: ChangeKind };

/** A store action the page takes. */
type PageAction = keyof typeof PAGE_ACTION_KINDS;

function isPageAction(name: string): name is PageAction {
  return Object.hasOwn(PAGE_ACTION_KINDS, name);
}

/** A connected client as its requests are answered: the name of its connection, which what it takes up ends with, how it hears the host, and what ends its link, null for one the host cannot end. */
interface ConnectedClient {
  connection: string;
  send: (message: HostMessage) => void;
  end: (() => void) | null;
}

/** The requests answered for the client they come from. */
type ClientRequestName = "registerAgent" | "listAgentTools" | "callAgentTool" | "undo" | "redo" | "goTo" | "restoreToRestorePoint";

type ClientApi = {
  readonly [Name in ClientRequestName]: (client: ConnectedClient, ...args: Parameters<HostApi[Name]>) => ReturnType<HostApi[Name]>;
};

function sessionView(snapshot: ProjectSessionSnapshot) {
  const { store: _store, ...view } = snapshot;
  return view;
}

/**
 * What a link that takes no store hears of an event: the session without the
 * store image, and no store update at all. A coding agent reaches the
 * modules, so the project's largest part is never copied for it.
 */
function withoutStore(event: HostEvent): HostEvent | null {
  switch (event.type) {
    case "store-update":
      return null;
    case "session":
      return event.store == null ? event : { type: "session", session: event.session };
    default:
      return event;
  }
}

/**
 * The project authority: it owns the session, the only writable store,
 * and the agent tools that act on it. Clients see the session and the
 * project's store through the events it sends and change them only
 * through requests; every connected client receives the same events in the
 * same order.
 */
export class ProjectHost implements HostEndpoint {
  readonly session: ProjectSession;
  private readonly api: Omit<HostApi, ClientRequestName>;
  private readonly clientApi: ClientApi;
  /** Each client's way of hearing the host, and whether it takes the project's store. */
  private readonly links = new Map<(message: HostMessage) => void, { store: boolean }>();
  private readonly disposers: (() => void)[] = [];

  /** The project store clients replicate, with the id of its image. */
  private observed: { id: string; store: ProjectStore; stopObserving: () => void } | null =
    null;
  /** Stops collecting the observed store's patches, while no connected client takes the store. */
  private stopPatches: (() => void) | null = null;
  private sentHostInfo: HostInfo;
  private pendingPatches: IJsonPatch[] = [];
  /** What the observed store held when its patches were last sent. */
  private sentState: unknown = null;
  private flushScheduled = false;
  /** The agents of the project and the agent interface. */
  readonly agents: AgentsHost;
  /** Each thread's cascade: the work it brings to the spec. */
  readonly cascades: CascadesHost;
  /** The threads assigned to agents and the work agents do on the spec. */
  readonly delegation: DelegationHost;

  /** How this host's projects are reached, for a host that serves each at a link of its own; null for one that serves them all. */
  private readonly projectLinks: ProjectLinks | null;

  constructor(
    session: ProjectSession,
    templates: TemplatesSource,
    sessions: SessionsSource,
    options: { projectLinks?: ProjectLinks } = {},
  ) {
    this.session = session;
    this.projectLinks = options.projectLinks ?? null;
    this.sentHostInfo = hostInfo(session.persistence.traits, this.projectLinks);
    const agentsSession = {
      keptBesideId: () => session.keptBesideId(),
      openOnlyProject: () => session.openOnlyProject(),
      keptBeside: (key: "agents") => session.keptBeside(key),
      keptForOtherImports: () => session.keptForOtherImports(),
      keepBeside: (key: "agents", value: unknown) => session.keepBeside(key, value),
    };
    this.agents = new AgentsHost(agentsSession, templates, sessions, (view) => {
      if (this.links.size > 0) this.broadcast({ type: "agents", view });
    });
    this.cascades = new CascadesHost(session, (view) => {
      if (this.links.size > 0) this.broadcast({ type: "cascades", view });
    });
    this.delegation = new DelegationHost(
      session,
      this.agents,
      this.cascades,
      (view) => {
        if (this.links.size > 0) this.broadcast({ type: "delegation", view });
      },
      [DOMAIN_MODEL_AGENT_ADDITION],
    );
    const moduleChange = <Result>(run: () => Result): Result => session.change("module change", run);
    this.api = {
      selectProject: (id, name, options) =>
        session.selectProject(id, name, options),
      backToProjects: () => session.backToProjects(),
      clearPersistenceError: () => session.clearPersistenceError(),
      enableModules: (name) => moduleChange(() => session.enableModules(name)),
      addModule: (name) => moduleChange(() => session.addModule(name)),
      archiveModule: (id, confirmed) => {
        this.delegation.clearModuleChange("archive", id, confirmed);
        moduleChange(() => session.archiveModule(id));
      },
      bringBackModule: (id, confirmed) => {
        this.delegation.clearModuleChange("bring back", id, confirmed);
        moduleChange(() => session.bringBackModule(id));
      },
      renameModule: (id, name) => moduleChange(() => session.renameModule(id, name)),
      moveModule: (id, place) => moduleChange(() => session.moveModule(id, place)),
      renameProject: (name) => session.renameProject(name),
      renameListedProject: (projectId, name) => session.renameListedProject(projectId, name),
      createProject: (name) => session.createProject(name),
      importNewProject: (text, fileName, name) => session.importNewProject(text, fileName, name),
      takeOverProject: () => session.takeOverProject(),
      importProjectFile: async (text, fileName, confirmed) => session.change("import", () => session.importProjectFile(text, fileName, this.delegation.checkReplacing(null, { confirmed }))),
      exportProject: (options, restorePointId) => session.exportProject(options, restorePointId),
      openChangedProject: (confirmed) => session.openChangedProject(this.delegation.checkReplacing(null, { confirmed })),
      keepShownProject: () => session.keepShownProject(),
      leaveProjectRemoved: () => session.leaveProjectRemoved(),
      checkMove: async (action, request) => {
        const move = action.kind === "undo" || action.kind === "redo" ? asAsked(action.kind, request) : action;
        // It asks nothing itself, so it opens no question.
        await session.checkMove(move, this.delegation.checkReplacing(move, { ...request, confirmed: [] }));
      },
      listSteps: () => session.listSteps(),
      listRestorePoints: () => session.listRestorePoints(),
      differenceFromNow: (target) => session.differenceFromNow(target),
      preview: async (target) => {
        const { state, difference, heldNow } = await session.preview(target);
        // The client holds the content of every module the project now shares with that state, as the changes before this answer reach it first.
        const modules = state.modules.map((entry) => {
          if (!heldNow.has(entry.id)) return entry;
          const { content: _held, ...rest } = entry;
          return rest;
        });
        // The page reads an item's kept versions only on demand.
        return { state: withoutItemHistory({ ...state, modules }), difference };
      },
      itemHistory: (scopeId, itemId) => session.itemHistory(scopeId, itemId),
      reportFocus: (place) => session.reportFocus(place),
      makeRestorePoint: (name) => session.makeRestorePoint(name),
      pinRestorePoint: (restorePointId) => session.pinRestorePoint(restorePointId),
      unpinRestorePoint: (restorePointId) => session.unpinRestorePoint(restorePointId),
      deleteRestorePoint: (restorePointId) => session.deleteRestorePoint(restorePointId),
      reportTimeZone: (timeZone) => session.reportTimeZone(timeZone),
      deleteProject: (projectId, options) => session.deleteProject(projectId, options),
      runStoreAction: (call) => {
        const { name } = call;
        if (!isPageAction(name)) throw new Error(`${name} is not an action the page takes.`);
        const assignTo = call.assignTo ?? null;
        const { scope, scopeId } = this.scopeOf(call);
        const before = this.cascades.clearStoreAction(scope, name, call.args);
        // Refused before any agent is stopped for it, when it would make the Holds of cascades overlap.
        const frozen = this.cascades.checkHeldApart(before, () => Reflect.apply(scope[name], scope, call.args));
        this.delegation.clearStoreAction(scope, scopeId, name, call.args, call.confirmed ?? [], assignTo, frozen);
        // The register is read before the action, which may remove the unit it starts from, such as a signed removal.
        const register = call.focusMove == null ? null : (scope.unitState(call.focusMove.from)?.register ?? null);
        let focusMovedTo: FocusPlace | null = null;
        // The arguments come as the page sent them; the action refuses what it cannot take.
        // Refused, and taken back, when it would make the Holds of cascades overlap.
        const result: unknown = session.change(PAGE_ACTION_KINDS[name], () => this.cascades.heldApart(before, () => Reflect.apply(scope[name], scope, call.args)), "spec owner", () => {
          focusMovedTo = this.focusAfter(call, scope, scopeId, register);
          return focusMovedTo;
        });
        this.cascades.storeActionDone(before);
        this.delegation.storeActionDone(scope, scopeId, name, call.args, result, assignTo);
        return { result, focusMovedTo };
      },
      runPersistence: (call) => this.runPersistence(call),
      ...this.agents.api,
      ...this.cascades.api,
      ...this.delegation.api,
    };
    this.clientApi = {
      registerAgent: ({ connection, send, end }, registration) => this.agents.register(connection, registration, (notice) => send({ type: "event", event: { type: "agent-notice", notice } }), end),
      listAgentTools: async ({ connection }) => this.agents.listTools(connection),
      callAgentTool: ({ connection }, name, args) => this.agents.callTool(name, args, { connection }),
      undo: async (client, request) => {
        const action = asAsked("undo", request);
        return session.undo(action.step, this.moveCheck(client, action, request));
      },
      redo: async (client, request) => {
        const action = asAsked("redo", request);
        return session.redo(action.step, this.moveCheck(client, action, request));
      },
      goTo: async (client, target, request) => session.goTo(target, this.moveCheck(client, { kind: "go to", target }, request)),
      restoreToRestorePoint: (client, restorePointId, request) => session.restoreToRestorePoint(restorePointId, this.moveCheck(client, { kind: "restore", restorePointId }, request)),
    };
  }

  /** What checks a move in the history a client asks for; the question it is refused with, if any, is open for that client, unless its connection ended meanwhile. */
  private moveCheck({ connection, send }: ConnectedClient, move: HistoryAction, request: MoveRequest): StateCheck {
    return this.delegation.checkReplacing(move, request, (asked) => {
      if (this.links.has(send)) this.session.moveQuestionAsked(asked, connection);
    });
  }

  /**
   * Observe the session and the project's store. Only while a client is
   * connected: a host nobody connected to holds no subscriptions.
   */
  private startObserving(): void {
    const initial = this.session.getSnapshot();
    this.sentHostInfo = hostInfo(this.session.persistence.traits, this.projectLinks);
    this.observe(initial.store);
    // The modules learn which project is open now, which may have opened before anyone was connected.
    this.agents.sessionChanged();
    this.cascades.sessionChanged();
    this.delegation.sessionChanged();
    this.disposers.push(this.session.subscribe(() => this.sessionChanged()));
  }

  private stopObserving(): void {
    this.stopCollectingPatches();
    this.observed?.stopObserving();
    this.observed = null;
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  connect(send: (message: HostMessage) => void, options: HostLinkOptions = {}): HostLink {
    const store = options.store ?? true;
    if (this.links.size === 0) this.startObserving();
    // Changes the existing clients have not seen yet are already part of the
    // image the new client starts from, so they go out first.
    this.flushUpdate();
    this.links.set(send, { store });
    // Patches are collected for a client that takes the store, so the first one starts it.
    if (store) this.startCollectingPatches();
    // Names this client to what it takes up, so that it ends with the connection.
    const connection = newId();
    const snapshot = this.session.getSnapshot();
    send({ type: "event", event: { type: "host", info: this.sentHostInfo } });
    send({
      type: "event",
      event: {
        type: "session",
        session: sessionView(snapshot),
        ...(store ? { store: this.storeImage() } : {}),
      },
    });
    send({ type: "event", event: { type: "agents", view: this.agents.view() } });
    send({ type: "event", event: { type: "cascades", view: this.cascades.view() } });
    send({ type: "event", event: { type: "delegation", view: this.delegation.view() } });
    const close = () => {
      if (!this.links.delete(send)) return;
      if (!this.takesStore()) this.stopCollectingPatches();
      this.agents.connectionEnded(connection);
      this.session.connectionEnded(connection);
      if (this.links.size === 0) this.stopObserving();
    };
    // The host ends a link only when it was given a way to: the link is let go
    // at once, so nothing more is sent through it or taken from it, and the
    // client hears that it ended.
    const end =
      options.end == null
        ? null
        : () => {
            if (!this.links.has(send)) return;
            close();
            options.end!();
          };
    const client: ConnectedClient = { connection, send, end };
    return {
      receive: (message: ClientMessage) => {
        if (this.links.has(send)) this.receive(client, message);
      },
      close,
    };
  }

  private broadcast(event: HostEvent): void {
    for (const [send, link] of this.links) {
      const heard = link.store ? event : withoutStore(event);
      if (heard != null) send({ type: "event", event: heard });
    }
  }

  private receive(client: ConnectedClient, message: ClientMessage): void {
    if (message.type !== "request") return;
    void this.respond(client, message);
  }

  private async respond(client: ConnectedClient, message: RequestMessage): Promise<void> {
    const { send } = client;
    let response: ResponseMessage;
    try {
      const value = await this.dispatch(client, message);
      response = { type: "response", id: message.id, ok: true, value };
    } catch (error) {
      response = { type: "response", id: message.id, ok: false, error: wireError(error) };
    }
    // A request's own changes always reach the client before its answer.
    this.flushUpdate();
    if (!this.links.has(send)) return;
    try {
      send(response);
    } catch (error) {
      // The answer itself could not be sent; the request still settles.
      send({ type: "response", id: message.id, ok: false, error: wireError(error) });
    }
  }

  private dispatch(client: ConnectedClient, { name, args }: RequestMessage): unknown {
    if (Object.hasOwn(this.clientApi, name)) {
      const handler = this.clientApi[name as ClientRequestName] as (client: ConnectedClient, ...args: unknown[]) => unknown;
      return handler(client, ...args);
    }
    if (!Object.hasOwn(this.api, name)) {
      throw new Error(`The project host has no request named ${String(name)}.`);
    }
    const handler = this.api[name as Exclude<RequestName, ClientRequestName>] as (...args: unknown[]) => unknown;
    return handler(...args);
  }

  /** The product level or the module a store action is addressed to, with its id. */
  private scopeOf(call: StoreActionCall): { scope: Store; scopeId: string } {
    const observed = this.observed;
    if (observed == null || observed.id !== call.store) {
      throw new Error("The project changed before the action reached it.");
    }
    const target = resolveAddress(observed.store, call.address);
    const scope = observed.store.allScopes.find((candidate) => candidate === target);
    if (scope == null) {
      throw new Error("What the action was meant for no longer exists.");
    }
    return { scope, scopeId: observed.store.idOf(scope) };
  }

  /** Where a store action on `scope` that moves the focus within `register` moved it, read once it ran; null for one that does not. */
  private focusAfter(call: StoreActionCall, scope: Store, scopeId: string, register: string | null): FocusPlace | null {
    const { focusMove } = call;
    if (focusMove == null) return null;
    const unitId = scope.unitAfterSigning(focusMove);
    return register == null || unitId == null ? null : { scopeId, register, unitId };
  }

  private runPersistence(call: PersistenceCall): unknown {
    const methods: Record<string, true> | undefined = Object.hasOwn(
      PERSISTENCE_METHODS,
      call.group,
    )
      ? PERSISTENCE_METHODS[call.group]
      : undefined;
    if (methods == null || !Object.hasOwn(methods, call.method)) {
      throw new Error(`Storage has no operation ${call.group}.${call.method}.`);
    }
    const group = this.session.persistence[call.group] as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    return group[call.method](...call.args);
  }

  private sessionChanged(): void {
    const snapshot = this.session.getSnapshot();
    this.agents.sessionChanged();
    this.cascades.sessionChanged();
    this.delegation.sessionChanged();
    const event: Extract<HostEvent, { type: "session" }> = {
      type: "session",
      session: sessionView(snapshot),
    };
    if (snapshot.store !== this.observed?.store) {
      this.observe(snapshot.store);
      // Only a client that shows the store needs its image; the others hear that the project moved.
      if (this.takesStore()) event.store = this.storeImage();
    }
    this.broadcast(event);
  }

  /** Whether any connected client takes the project's store, so that its image is only built for one that does. */
  private takesStore(): boolean {
    for (const link of this.links.values()) if (link.store) return true;
    return false;
  }

  /** Observe another project store; what the previous one still had pending goes with it. */
  private observe(store: ProjectStore): void {
    this.observed?.stopObserving();
    this.stopCollectingPatches();

    // Flushed when the change finishes; what waits may have changed with it.
    const stopSnapshots = onSnapshot(store, () => {
      this.flushUpdate();
      this.cascades.storeChanged();
      this.delegation.storeChanged();
    });

    this.observed = {
      id: newId(),
      store,
      stopObserving: stopSnapshots,
    };
    if (this.takesStore()) this.startCollectingPatches();
  }

  /**
   * Collect the observed store's patches for the clients that replicate it.
   * Without one connected, a patch would be collected for nobody.
   */
  private startCollectingPatches(): void {
    const observed = this.observed;
    if (observed == null || this.stopPatches != null) return;
    this.pendingPatches = [];
    this.sentState = getSnapshot(observed.store);
    this.stopPatches = onPatch(observed.store, (patch) => {
      this.pendingPatches.push(patch);
    });
  }

  private stopCollectingPatches(): void {
    this.stopPatches?.();
    this.stopPatches = null;
    this.pendingPatches = [];
  }

  private storeImage(): StoreImage {
    const observed = this.observed!;
    return {
      id: observed.id,
      // The page reads an item's kept versions only on demand.
      snapshot: withoutItemHistory(getSnapshot(observed.store)),
    };
  }

  /** A store event or history change made outside any store change still reaches clients. */
  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flushUpdate();
    });
  }

  /**
   * Send what the project's store went through since the last
   * update.
   */
  private flushUpdate(): void {
    if (this.observed == null || this.pendingPatches.length === 0) return;
    const { sentState } = this;
    const patches = pagePatches(this.pendingPatches);
    this.pendingPatches = [];
    this.sentState = getSnapshot(this.observed.store);
    // A change tried and taken back leaves the store as it was last sent.
    if (sharedWith(sentState, this.sentState) === sentState) return;
    if (patches.length > 0) this.broadcast({ type: "store-update", update: { patches } });
  }
}
