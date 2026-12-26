import { UserFacingError } from "lib/errors";
import { newId } from "utilities";

import { AgentEventKind, type AgentId, type ConnectionDetails, type ContextPart, isArchived, keptSince, lastActivityOf, parseLetIn, parseStoredAgents, type StoredAgent, storedAgentsRecord } from "./record";
import type { SessionsSource } from "./sessions";
import { type Template, type TemplatesSource, templateView } from "./templates";
import { agentLabel, type AgentsView, type AgentView, identifierOf, identityOf, labelOfId, sameName } from "./view";

/** A message sent into a coding agent's session: its text and what it is about. */
export interface AgentNotice {
  content: string;
  meta: Record<string, string>;
}

/** What a coding agent's connection tells when it opens. */
export interface Registration {
  /** The hash of the session its coding tool tells; null for a coding tool that tells none. */
  session: string | null;
  /** The session id itself, kept only on this computer, never in the project; null for a coding tool that tells none. */
  sessionId: string | null;
  details: ConnectionDetails;
}

/**
 * The sessionless coding agents a connection serves, as the one serving that
 * connection keeps them, so that they are served again when it comes back
 * after the process serving the project started anew. They are kept there,
 * with the rest of what brings the connection back, and never in the project,
 * so they are forgotten with the connection.
 */
export interface KeptAgents {
  /** The agents kept last. */
  readonly ids: readonly AgentId[];
  /** Keep the agents served now in place of them; never throws, as a storage that cannot keep them is no reason to refuse a change. */
  keep(ids: readonly AgentId[]): void;
}

/** A connection of a coding agent to the project, while it is open. */
interface LiveConnection {
  session: string | null;
  openedAt: string;
  details: ConnectionDetails;
  tell: (notice: AgentNotice) => void;
  /** Ends the connection from the project's side; null for one the project cannot end. */
  end: (() => void) | null;
  /** For a sessionless connection: the agents that named themselves or called through it, those with no name yet included. */
  sessionless: Set<AgentId>;
  /** Where those agents are kept for the connection to come back with; null for a connection that does not come back. */
  keptAgents: KeptAgents | null;
}

/** The agent a call comes from, once the call may go on. */
export interface CallingAgent {
  id: AgentId;
  kind: "internal" | "coding";
  /** The agent as the spec owner reads it, which signs what it writes. */
  label: string;
}

/** Who calls the agent interface: a coding agent through a connection, or an internal agent the system runs. */
export type AgentCaller = { connection: string } | { internalAgent: AgentId; stopped: AbortSignal };

/** How a coding agent's naming of itself ended: named, or asking for the name of a coding agent not connected. */
export interface Naming {
  agentId: AgentId;
  sessionless: boolean;
  /** It asks for the name of a coding agent not connected, which the spec owner is asked about. */
  asksForName: boolean;
  /** It is a sessionless coding agent the spec owner let in before, which stays let in, so they are not asked again. */
  letIn: boolean;
}

type CodingAgent = StoredAgent & { kind: "coding" };

/** A coding agent with no name asking for the name of a coding agent not connected: the asker, and the name as it typed it. */
interface NameRequest {
  asker: AgentId;
  name: string;
}


/** The one tool a coding agent may call before it is let in. */
export const NAME_TOOL = "name_yourself";

/** What a coding agent that has no name is told, as it connects and whenever it calls another tool. */
export const NAME_YOURSELF_TEXT = `Before anything else, give yourself a name with ${NAME_TOOL}: take it from your conversation with your user, or ask your user for one when that conversation gives none.`;

/** What an agent whose name another agent has is told to do. */
const WRONG_AGENT_TEXT = "The spec owner may be talking to the wrong agent: tell them so, and do not take another name to carry on.";

const now = () => new Date().toISOString();

/** How long an agent's last activity stands before a later one is kept: keeping one writes to storage, and an agent may read many times a minute. */
const ACTIVITY_KEPT_EVERY_MS = 60_000;

/** An agent that does something in the project now, as the project keeps it from then on: the same while its last activity still stands. */
function activeNow(agent: StoredAgent): StoredAgent {
  const at = now();
  return Date.parse(at) - Date.parse(lastActivityOf(agent)) < ACTIVITY_KEPT_EVERY_MS ? agent : { ...agent, lastActiveAt: at };
}

/** Whether an agent is a sessionless coding agent not archived, which its id alone names. */
const isSessionlessInUse = (agent: StoredAgent): boolean => agent.kind === "coding" && agent.session == null && !isArchived(agent.timeline);

/**
 * Of the coding agents let in, those the project keeps as let in: the
 * sessionless ones not archived. Such an agent shows itself by nothing but
 * the id the system gave it, the same id before and after its MCP session or
 * the process serving the project ends, so it stays let in until the spec
 * owner disconnects or archives it. A coding agent with a session is asked
 * about each time its session connects again, so its letting in is not kept.
 */
function keptLetIn(stored: readonly StoredAgent[], letIn: ReadonlySet<AgentId>): AgentId[] {
  return stored.filter((agent) => isSessionlessInUse(agent) && letIn.has(agent.id)).map(({ id }) => id);
}

/** Whether a copy of an agent, kept for one import, went further than another import's: it got its name there, or was archived or restored more often. */
function wentFurther(copy: StoredAgent, other: StoredAgent): boolean {
  if ((copy.name == null) !== (other.name == null)) return copy.name != null;
  return copy.timeline.length > other.timeline.length;
}

/**
 * The agents of the open project: the internal agents and the named coding
 * agents it keeps, each connection of a coding agent while it is open, the
 * agents not named yet, and whom the spec owner let in. Every rule on names,
 * sessions, ids and letting in lives here.
 */
export class AgentRegistry {
  private stored: StoredAgent[] = [];
  /** The agents kept for the project's other imports, by id: `view` tells who they are, and nothing else reads them, as they are not the project's now. */
  private ofOtherImports: ReadonlyMap<AgentId, StoredAgent> = new Map();
  private readonly connections = new Map<string, LiveConnection>();
  /** The agent of each session whose coding agent has no name yet, while a connection of it is open. */
  private readonly unnamedSessions = new Map<string, AgentId>();
  /**
   * Coding agents the spec owner let in: one with a session since its session
   * last connected or it last named itself, and a sessionless one until it is
   * disconnected or archived, which the project keeps with its agents.
   */
  private letIn = new Set<AgentId>();
  /** Coding agents the spec owner is asked whether to let in. */
  private readonly asking = new Set<AgentId>();
  /**
   * By a coding agent not connected, the request of the coding agent with no
   * name that gave itself its name. A request lasts while the asker is
   * connected and still has no name, and the agent whose name it asks for
   * stays not connected and not archived.
   */
  private readonly nameRequests = new Map<AgentId, NameRequest>();
  /**
   * By the id a sessionless coding agent was given, the agent the spec owner
   * let it go on as, until it calls by that agent's id: its next call by the
   * id it was given is refused with the id to pass instead, since a message
   * sent into its session may never reach it.
   */
  private readonly wentOnAs = new Map<AgentId, AgentId>();
  private readonly listeners = new Set<() => void>();
  private readonly archivedListeners = new Set<(agentId: AgentId) => void>();
  private readonly letInListeners = new Set<(agentId: AgentId) => void>();

  constructor(
    readonly templates: TemplatesSource,
    /** Where this computer keeps each coding agent's session id. */
    private readonly sessions: SessionsSource,
    /** Keep the agents beside the open project; nothing while none is open. */
    private readonly keep: (record: unknown) => void,
  ) {
    templates.subscribe(() => this.changed());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Hear of each agent the spec owner archives, once it is archived. */
  onArchived(listener: (agentId: AgentId) => void): () => void {
    this.archivedListeners.add(listener);
    return () => this.archivedListeners.delete(listener);
  }

  /** Hear of each coding agent the spec owner lets in. */
  onLetIn(listener: (agentId: AgentId) => void): () => void {
    this.letInListeners.add(listener);
    return () => this.letInListeners.delete(listener);
  }

  private changed(): void {
    this.endLapsedNameRequests();
    this.keepServedAgents();
    for (const listener of this.listeners) listener();
  }

  /** Keep, for each connection that can come back, the sessionless agents it serves now, when they are others than it keeps. */
  private keepServedAgents(): void {
    for (const { sessionless, keptAgents } of this.connections.values()) {
      if (keptAgents == null) continue;
      const { ids } = keptAgents;
      if (ids.length !== sessionless.size || ids.some((id) => !sessionless.has(id))) keptAgents.keep([...sessionless]);
    }
  }

  /** End each name request whose asker left or got a name, or whose agent connected or was archived, telling the asker when it still can be. */
  private endLapsedNameRequests(): void {
    for (const [holderId, { asker }] of this.nameRequests) {
      if (this.connectionsOf(asker).length === 0 || this.stored.some(({ id }) => id === asker)) {
        this.nameRequests.delete(holderId);
        continue;
      }
      const holder = this.stored.find(({ id }) => id === holderId)!;
      if (isArchived(holder.timeline)) {
        this.nameRequests.delete(holderId);
        this.tell(asker, { content: `The agent that had the name “${holder.name}” was archived: name yourself again to take its name.`, meta: { refused: "true" } });
      } else if (this.connectionsOf(holderId).length > 0) {
        this.nameRequests.delete(holderId);
        this.tell(asker, { content: `The agent that has the name “${holder.name}” connected, so you cannot have its name. ${WRONG_AGENT_TEXT}`, meta: { refused: "true" } });
      }
    }
  }

  /** Save the agents, with whom the spec owner let in as `letIn` gives, the agents let in now unless given. */
  private save(stored: StoredAgent[], letIn: ReadonlySet<AgentId> = this.letIn): void {
    // Kept before it is taken as saved: a storage that cannot keep it throws,
    // so the registry never holds an agent, or lets one in, as the project
    // does not.
    this.keep(storedAgentsRecord(stored, keptLetIn(stored, letIn)));
    this.stored = stored;
    this.letIn = new Set(letIn);
    this.changed();
  }

  private update(agentId: AgentId, change: (agent: StoredAgent) => StoredAgent, letIn?: ReadonlySet<AgentId>): void {
    this.save(this.stored.map((agent) => (agent.id === agentId ? change(agent) : agent)), letIn);
  }

  /**
   * Note that an agent did something in the project now, by a call that
   * changes nothing else of it. Storage that cannot keep that is no reason to
   * refuse the call: the session logs why, and the agent's next call tries
   * again.
   */
  private noteActivity(agentId: AgentId): void {
    const agent = this.stored.find(({ id }) => id === agentId)!;
    const active = activeNow(agent);
    if (active === agent) return;
    try {
      this.update(agentId, () => active);
    } catch {
      // Its last activity stays as it was, in storage and here.
    }
  }

  /** The agents let in now, and `agentId` with them. */
  private letInWith(agentId: AgentId): Set<AgentId> {
    return new Set(this.letIn).add(agentId);
  }

  /**
   * A project opened, with the agents its record keeps. The sessionless
   * coding agents it keeps as let in are let in again, so one that passes its
   * id goes on as before, whether its MCP session or the process that let it
   * in ended since or not. No other coding agent is let in; each whose
   * session is connected now is asked about, as its session connected again.
   */
  load(record: unknown): void {
    this.stored = parseStoredAgents(record);
    this.letIn = new Set(keptLetIn(this.stored, new Set(parseLetIn(record))));
    this.asking.clear();
    this.nameRequests.clear();
    this.unnamedSessions.clear();
    for (const connection of this.connections.values()) {
      if (connection.session == null) {
        connection.sessionless.clear();
        continue;
      }
      const named = this.namedOfSession(connection.session);
      if (named == null) this.unnamedOfSession(connection.session);
      else this.asking.add(named.id);
    }
    this.changed();
  }

  /** The agents the session keeps for the project's other imports, by their records there; one kept for several of them is told by the copy that went furthest. */
  loadOtherImports(records: readonly unknown[]): void {
    const others = new Map<AgentId, StoredAgent>();
    for (const agent of records.flatMap(parseStoredAgents)) {
      const known = others.get(agent.id);
      if (known == null || wentFurther(agent, known)) others.set(agent.id, agent);
    }
    this.ofOtherImports = others;
    this.changed();
  }

  /** The open project's agents, the unnamed coding agents connected now included, with who the agents of its other imports are. */
  view(): AgentsView {
    const templates = this.templates.read();
    const agents = this.agentViews();
    const now = new Set(agents.map(({ id }) => id));
    const others = [...this.ofOtherImports.values()].filter(({ id }) => !now.has(id));
    return { agents, ofOtherImports: others.map((agent) => identityOf(agent, templates)), templates: templates.map(templateView) };
  }

  private agentViews(): AgentView[] {
    const templates = this.templates.read();
    const kept = this.stored.map((agent): AgentView => {
      const identity = identityOf(agent, templates);
      const { archived } = identity;
      const times = { keptSince: keptSince(agent), lastActiveAt: lastActivityOf(agent) };
      if (agent.kind === "internal") {
        return {
          ...identity,
          ...times,
          kind: "internal",
          connected: false,
          letIn: true,
          askingToLetIn: false,
          nameRequest: null,
          details: null,
          session: null,
          reachable: !archived,
        };
      }
      const live = archived ? [] : this.connectionsOf(agent.id);
      const asker = this.nameRequests.get(agent.id)?.asker;
      return {
        ...identity,
        ...times,
        kind: "coding",
        connected: live.length > 0,
        letIn: this.letIn.has(agent.id),
        askingToLetIn: this.asking.has(agent.id) || asker != null,
        nameRequest: asker == null ? null : { askerId: asker, details: this.connectionsOf(asker).at(-1)!.details },
        details: live.at(-1)?.details ?? agent.details,
        session: agent.session == null ? null : this.sessions.idOf(agent.session),
        reachable: live.some(({ details }) => details.reachable),
      };
    });
    const unnamed = [...this.unnamedSessions].map(([session, id]): AgentView => {
      const live = [...this.connections.values()].filter((connection) => connection.session === session);
      return {
        id,
        kind: "coding",
        name: null,
        identifier: identifierOf(id),
        archived: false,
        keptSince: null,
        lastActiveAt: live[0]!.openedAt,
        timeline: [],
        template: null,
        connected: true,
        letIn: false,
        askingToLetIn: false,
        nameRequest: null,
        details: live.at(-1)?.details ?? null,
        session: this.sessions.idOf(session),
        reachable: live.some(({ details }) => details.reachable),
      };
    });
    return [...kept, ...unnamed];
  }

  /** An agent as others see it; null for an id no agent has. */
  agent(agentId: AgentId): AgentView | null {
    return this.agentViews().find(({ id }) => id === agentId) ?? null;
  }

  /** An agent's label as the spec owner reads it. */
  label(agentId: AgentId): string {
    return labelOfId(this.agentViews(), agentId);
  }

  // Coding agents and their connections.

  private namedOfSession(session: string): CodingAgent | null {
    return this.stored.find((agent): agent is CodingAgent => agent.kind === "coding" && !isArchived(agent.timeline) && agent.session === session) ?? null;
  }

  /** The unnamed coding agent of a session, made the first time it is needed. */
  private unnamedOfSession(session: string): AgentId {
    let id = this.unnamedSessions.get(session);
    if (id == null) {
      id = newId();
      this.unnamedSessions.set(session, id);
    }
    return id;
  }

  /** The session of an unnamed coding agent connected now; null for none. */
  private sessionOfUnnamed(agentId: AgentId): string | null {
    return [...this.unnamedSessions].find(([, id]) => id === agentId)?.[0] ?? null;
  }

  /** The open connections of a coding agent, named or not. */
  private connectionsOf(agentId: AgentId): LiveConnection[] {
    const agent = this.stored.find(({ id }) => id === agentId);
    return [...this.connections.values()].filter((connection) => {
      if (connection.session != null) return agent?.kind === "coding" && !isArchived(agent.timeline) ? agent.session === connection.session : this.unnamedSessions.get(connection.session) === agentId;
      return connection.sessionless.has(agentId);
    });
  }

  /** What the latest open connection of a coding agent tells. */
  private latestDetails(agentId: AgentId): ConnectionDetails {
    return this.connectionsOf(agentId).at(-1)!.details;
  }

  /** The coding agent whose name an unnamed coding agent asks for; null while it asks for none. */
  private nameAskedForBy(asker: AgentId): AgentId | null {
    return [...this.nameRequests].find(([, request]) => request.asker === asker)?.[0] ?? null;
  }

  /**
   * A coding agent's connection opened. All connections a coding tool tells
   * of the same session are one coding agent; once every connection of a
   * named one had ended, its session connecting again asks the spec owner
   * whether to let it in. A connection that comes back, with the agents kept
   * for it, serves those of them again that the open project still has as
   * sessionless and not archived; one the spec owner disconnected is not
   * among them, as it left the connection then. The project is open by then,
   * since no agent is known before.
   */
  connect(connection: string, registration: Registration, tell: (notice: AgentNotice) => void, end: (() => void) | null = null, keptAgents: KeptAgents | null = null): void {
    const { session, sessionId, details } = registration;
    if (session != null && sessionId != null) this.sessions.remember(session, sessionId);
    const again = session != null && ![...this.connections.values()].some((other) => other.session === session);
    const servedAgain = this.stored.filter((agent) => isSessionlessInUse(agent) && keptAgents?.ids.includes(agent.id) === true).map(({ id }) => id);
    this.connections.set(connection, { session, openedAt: now(), details, tell, end, sessionless: new Set(servedAgain), keptAgents });
    if (session != null) {
      const named = this.namedOfSession(session);
      if (named == null) this.unnamedOfSession(session);
      else {
        if (again) {
          this.letIn.delete(named.id);
          this.asking.add(named.id);
        }
        this.update(named.id, (agent) => ({ ...agent, details }));
        return;
      }
    }
    this.changed();
  }

  /** A connection ended; the agents it served stay, with their names, and each left with no connection is no longer asked about. */
  disconnect(connection: string): void {
    const ended = this.connections.get(connection);
    if (ended == null) return;
    this.connections.delete(connection);
    if (ended.session != null && ![...this.connections.values()].some(({ session }) => session === ended.session)) {
      this.unnamedSessions.delete(ended.session);
      const named = this.namedOfSession(ended.session);
      if (named != null) this.asking.delete(named.id);
    }
    for (const agentId of ended.sessionless) if (this.connectionsOf(agentId).length === 0) this.asking.delete(agentId);
    this.changed();
  }

  /** Whether a coding agent's connection tells no session. */
  isSessionless(connection: string): boolean {
    return this.connections.get(connection)?.session === null;
  }

  /**
   * What a sessionless call names by the id the system gave it: the coding
   * agent with that id; the id itself when it was given to an agent of this
   * connection that has no name yet; or null when it is an archived agent's,
   * whose later use is a new agent's.
   */
  private sessionlessAgent(live: LiveConnection, agentId: unknown): CodingAgent | AgentId | null {
    if (typeof agentId === "string") {
      const wentOnAs = this.wentOnAs.get(agentId);
      if (wentOnAs != null) throw new UserFacingError(`${this.goneOnAsText(wentOnAs)} Call again with it.`);
      for (const [given, holder] of this.wentOnAs) if (holder === agentId) this.wentOnAs.delete(given);
      const agent = this.stored.find((candidate) => candidate.id === agentId);
      if (agent == null && live.sessionless.has(agentId)) return agentId;
      if (agent?.kind === "coding" && agent.session == null) return isArchived(agent.timeline) ? null : agent;
    }
    throw new UserFacingError(`${JSON.stringify(agentId)} is no id the system gave a coding agent. Name yourself with ${NAME_TOOL} without an agentId to be given one.`);
  }

  /** Refuse a call from a coding agent that has no name, telling it why. */
  private refuseUnnamed(agentId: AgentId): never {
    const askedFor = this.nameAskedForBy(agentId);
    if (askedFor != null) {
      throw new UserFacingError(`The spec owner has not given you the name “${this.stored.find(({ id }) => id === askedFor)!.name}” yet, so nothing but naming yourself is open to you. They are asked whether to; wait for them, then call again.`);
    }
    throw new UserFacingError(`You have no name yet, so nothing else is open to you. ${NAME_YOURSELF_TEXT}`);
  }

  /** The agent a call comes from, as `callingAgent` lets it through, whose last activity the call is. */
  caller(caller: AgentCaller, givenId: unknown): CallingAgent {
    const calling = this.callingAgent(caller, givenId);
    this.noteActivity(calling.id);
    return calling;
  }

  /**
   * The agent a call comes from, refused unless it may call more than
   * `name_yourself`: an internal agent that is not archived, or a coding
   * agent that has a name and that the spec owner let in since it last
   * named itself or its session last connected. A sessionless coding agent
   * passes the id the system gave it with every call.
   */
  private callingAgent(caller: AgentCaller, givenId: unknown): CallingAgent {
    if ("internalAgent" in caller) {
      // The run was stopped while its call was on its way, such as for an import, which may bring the same agent.
      if (caller.stopped.aborted) throw new UserFacingError("The spec owner stopped this run.");
      const agent = this.agent(caller.internalAgent);
      if (agent == null || agent.kind !== "internal" || agent.archived) throw new UserFacingError("This agent is archived.");
      return { id: agent.id, kind: "internal", label: agentLabel(agent) };
    }
    const connection = this.connections.get(caller.connection);
    if (connection == null) throw new UserFacingError("This connection to the project has ended.");
    let agentId: AgentId;
    if (connection.session != null) {
      const named = this.namedOfSession(connection.session);
      if (named == null) this.refuseUnnamed(this.unnamedOfSession(connection.session));
      agentId = named.id;
    } else {
      if (givenId == null) {
        throw new UserFacingError(`Pass agentId, the id the system gave you when you named yourself, with every call. If you have none, ${NAME_YOURSELF_TEXT.charAt(0).toLowerCase()}${NAME_YOURSELF_TEXT.slice(1)}`);
      }
      const agent = this.sessionlessAgent(connection, givenId);
      if (agent == null) throw new UserFacingError(`That id is an archived agent's, so you are a new coding agent with no name. ${NAME_YOURSELF_TEXT}`);
      if (typeof agent === "string") this.refuseUnnamed(agent);
      agentId = agent.id;
      if (!connection.sessionless.has(agentId)) {
        connection.sessionless.add(agentId);
        this.changed();
      }
    }
    if (!this.letIn.has(agentId)) {
      throw new UserFacingError(
        this.asking.has(agentId)
          ? "The spec owner has not let you in yet, so nothing but naming yourself is open to you. They are asked whether to let you in; wait for them, then call again."
          : `The spec owner has not let you in, so nothing but naming yourself is open to you. Name yourself again with ${NAME_TOOL} to be asked about again.`,
      );
    }
    return { id: agentId, kind: "coding", label: this.label(agentId) };
  }

  /** The agent in use other than `self` that has a name, letters of either case counting as the same; null for none. Archived agents give up their names. */
  private holderOf(name: string, self: AgentId | null): AgentView | null {
    return this.agentViews().find((agent) => agent.id !== self && !agent.archived && agent.name != null && sameName(agent.name, name)) ?? null;
  }

  /** Refuse, for the spec owner, a name no agent other than `self` can be given. */
  private refuseNameForSpecOwner(name: string, self: AgentId): void {
    if (name.length === 0) throw new UserFacingError("A name cannot be empty.");
    const holder = this.holderOf(name, self);
    if (holder == null) return;
    throw new UserFacingError(`“${agentLabel(holder)}” has that name${holder.kind === "coding" && !holder.connected ? " and is not connected" : ""}: archive it first to give its name to another agent.`);
  }

  /** The spec owner is asked whether to let a coding agent in. */
  private ask(agentId: AgentId): void {
    this.letIn.delete(agentId);
    this.asking.add(agentId);
  }

  /**
   * A coding agent names itself through a connection, or names itself again,
   * such as after its session connected again; the spec owner is then asked
   * whether to let it in. A sessionless one is given an id of its own the
   * first time, and gets the same id back each time it passes it; once let
   * in, it stays let in when it names itself again by that id, such as from
   * a new MCP session after its last one was lost, since every call it makes
   * shows the same id. An agent with no name may give itself the name of a
   * coding agent not connected: the spec owner is then asked whether to
   * archive that agent, so that this one has its name as a new agent, or to
   * let this one go on as that agent.
   */
  nameSelf(connection: string, name: string, givenId: unknown): Naming {
    const live = this.connections.get(connection);
    if (live == null) throw new UserFacingError("This connection to the project has ended.");
    const trimmed = name.trim();
    const sessionless = live.session == null;
    const given = sessionless && givenId != null ? this.sessionlessAgent(live, givenId) : null;
    const existing = live.session != null ? this.namedOfSession(live.session) : typeof given === "string" ? null : given;
    if (existing != null) {
      if (!sameName(existing.name, trimmed)) {
        throw new UserFacingError(`You already have the name “${existing.name}”, and an agent keeps its name. ${WRONG_AGENT_TEXT}`);
      }
      if (sessionless) live.sessionless.add(existing.id);
      const staysLetIn = sessionless && this.letIn.has(existing.id);
      if (!staysLetIn) this.ask(existing.id);
      this.update(existing.id, () => activeNow({ ...existing, details: live.details }));
      return { agentId: existing.id, sessionless, asksForName: false, letIn: staysLetIn };
    }
    if (trimmed.length === 0) throw new UserFacingError("A name cannot be empty.");
    const id = live.session != null ? this.unnamedOfSession(live.session) : typeof given === "string" ? given : newId();
    if (sessionless) live.sessionless.add(id);
    const askedBefore = this.nameAskedForBy(id);
    if (askedBefore != null) this.nameRequests.delete(askedBefore);
    const holder = this.holderOf(trimmed, id);
    if (holder != null) {
      const asked = this.nameRequests.has(holder.id);
      if (holder.kind !== "coding" || holder.connected || asked) {
        this.changed();
        throw new UserFacingError(
          asked ? `Another coding agent is asking for the name “${holder.name}”. ${WRONG_AGENT_TEXT}` : `Another agent has the name “${holder.name}”. ${WRONG_AGENT_TEXT}`,
        );
      }
      this.nameRequests.set(holder.id, { asker: id, name: trimmed });
      this.changed();
      return { agentId: id, sessionless, asksForName: true, letIn: false };
    }
    if (live.session != null) this.unnamedSessions.delete(live.session);
    this.ask(id);
    this.save([...this.stored, { id, kind: "coding", name: trimmed, session: live.session, namedAt: now(), timeline: [], details: live.details }]);
    return { agentId: id, sessionless, asksForName: false, letIn: false };
  }

  /**
   * The spec owner names an agent that has no name: an internal agent, or a
   * connected coding agent, which is then let in, since the spec owner chose
   * it. Refused with why, for the spec owner.
   */
  nameBySpecOwner(agentId: AgentId, name: string): void {
    const trimmed = name.trim();
    this.refuseNameForSpecOwner(trimmed, agentId);
    const kept = this.stored.find(({ id }) => id === agentId);
    if (kept != null) {
      if (kept.name != null) throw new UserFacingError(`That agent already has the name “${kept.name}”, and an agent keeps its name.`);
      this.update(agentId, (agent) => ({ ...agent, name: trimmed }));
      return;
    }
    const session = this.sessionOfUnnamed(agentId);
    if (session == null) throw new UserFacingError("That coding agent is no longer connected, so it names itself when it connects again.");
    const details = this.latestDetails(agentId);
    this.unnamedSessions.delete(session);
    this.save([...this.stored, { id: agentId, kind: "coding", name: trimmed, session, namedAt: now(), timeline: [], details }], this.letInWith(agentId));
    for (const listener of this.letInListeners) listener(agentId);
  }

  /** The spec owner lets a coding agent in, or refuses to, which the agent is told. */
  answerLetIn(agentId: AgentId, letIn: boolean): void {
    const agent = this.agent(agentId);
    if (agent == null || agent.kind !== "coding" || agent.archived) throw new UserFacingError("That coding agent is archived.");
    if (!this.asking.delete(agentId)) throw new UserFacingError(`“${agentLabel(agent)}” is no longer asking to be let in.`);
    if (letIn) {
      this.save(this.stored, this.letInWith(agentId));
      this.tell(agentId, { content: `The spec owner let you in as “${agent.name}”: the project is open to you.`, meta: { letIn: "true" } });
      for (const listener of this.letInListeners) listener(agentId);
      return;
    }
    this.changed();
    this.tell(agentId, { content: `The spec owner did not let you in as “${agent.name}”, so nothing but naming yourself is open to you. If they meant you to work on the project, ask them; do not take another name to carry on.`, meta: { refused: "true" } });
  }

  /**
   * The spec owner disconnects a connected coding agent that has a name: each
   * connection of its session ends, and a sessionless one leaves each
   * connection it called through, which goes on serving the other agents
   * that call through it. It is no longer let in, so it is let in again only
   * when the spec owner lets it in, asked about as on a new connection: one
   * with a session as its session connects again, a sessionless one as it
   * names itself again. It keeps its name, its id and its work, as when its
   * connection ends by itself.
   */
  disconnectAgent(agentId: AgentId): void {
    const agent = this.agent(agentId);
    if (agent == null || agent.kind !== "coding" || agent.archived || agent.name == null) throw new UserFacingError("Only a coding agent that has a name and is not archived can be disconnected.");
    if (!agent.connected) throw new UserFacingError(`“${agentLabel(agent)}” is not connected.`);
    const ending = this.connectionsOf(agentId).filter(({ session }) => session != null);
    if (ending.some(({ end }) => end == null)) throw new UserFacingError(`“${agentLabel(agent)}” is connected in a way the project cannot end.`);
    for (const connection of this.connections.values()) connection.sessionless.delete(agentId);
    this.asking.delete(agentId);
    const letIn = new Set(this.letIn);
    letIn.delete(agentId);
    this.save(this.stored, letIn);
    for (const { end } of ending) end!();
  }

  /** The request for the name of `holderId`, refused while none is. */
  private requestFor(holderId: AgentId): NameRequest {
    const request = this.nameRequests.get(holderId);
    if (request == null) throw new UserFacingError(`No coding agent is asking for the name of “${this.label(holderId)}” any more.`);
    return request;
  }

  /**
   * The spec owner refuses a coding agent the name of a coding agent not
   * connected, which the asker is told; both stay as they are.
   */
  refuseNameRequest(holderId: AgentId): void {
    const { asker, name } = this.requestFor(holderId);
    this.nameRequests.delete(holderId);
    this.changed();
    this.tell(asker, { content: `The spec owner did not give you the name “${name}”, so nothing but naming yourself is open to you. ${WRONG_AGENT_TEXT}`, meta: { refused: "true" } });
  }

  /**
   * The spec owner gives a coding agent the name of a coding agent not
   * connected: that agent is archived, and the asker, a new agent with
   * nothing from the archived agent, is named by it and let in.
   */
  grantNameRequest(holderId: AgentId): void {
    const { asker, name } = this.requestFor(holderId);
    const connection = this.connectionsOf(asker).at(-1)!;
    this.nameRequests.delete(holderId);
    this.archive(holderId);
    if (connection.session != null) this.unnamedSessions.delete(connection.session);
    this.save([...this.stored, { id: asker, kind: "coding", name, session: connection.session, namedAt: now(), timeline: [], details: connection.details }], this.letInWith(asker));
    const id = connection.session == null ? ` Your id is ${asker}: pass it as agentId with every call.` : "";
    this.tell(asker, { content: `The spec owner archived the agent that had the name “${name}” and let you in by it, as a new agent: none of that agent's work is yours.${id}`, meta: { letIn: "true" } });
    for (const listener of this.letInListeners) listener(asker);
  }

  /**
   * The spec owner lets a coding agent go on as the coding agent not
   * connected whose name it asks for: that agent, with its id, name and
   * work, is served by the asker's session from now on, and is let in; the
   * session it had before is a new agent's should it connect again.
   */
  goOnAs(holderId: AgentId): void {
    const { asker } = this.requestFor(holderId);
    const connection = this.connectionsOf(asker).at(-1)!;
    this.nameRequests.delete(holderId);
    if (connection.session != null) this.unnamedSessions.delete(connection.session);
    for (const live of this.connections.values()) if (live.sessionless.delete(asker)) live.sessionless.add(holderId);
    if (connection.session == null) this.wentOnAs.set(asker, holderId);
    this.asking.delete(holderId);
    this.update(holderId, (agent) => (agent.kind === "coding" ? { ...agent, session: connection.session, details: connection.details } : agent), this.letInWith(holderId));
    this.tell(holderId, { content: this.goneOnAsText(holderId), meta: { letIn: "true" } });
    for (const listener of this.letInListeners) listener(holderId);
  }

  /** What a coding agent the spec owner let go on as another is told, with the id to pass from now on when it is sessionless. */
  private goneOnAsText(holderId: AgentId): string {
    const holder = this.stored.find(({ id }) => id === holderId)!;
    const id = holder.kind === "coding" && holder.session == null ? ` Your id is now ${holderId}: pass it as agentId with every call.` : "";
    return `The spec owner let you go on as “${holder.name}”: its threads and its work are yours, but not its earlier conversation, so read what it was doing before you carry on.${id}`;
  }

  /**
   * Send a message into a coding agent's session, through its latest open
   * connection whose coding tool lets the project do so. False when it could
   * not be sent.
   */
  tell(agentId: AgentId, notice: AgentNotice): boolean {
    const connection = this.connectionsOf(agentId).findLast(({ details }) => details.reachable);
    if (connection == null) return false;
    connection.tell(notice);
    return true;
  }

  // Internal agents.

  private template(templateId: string): Template {
    const template = this.templates.read().find(({ id }) => id === templateId);
    if (template == null) throw new UserFacingError("That template was removed.");
    return template;
  }

  /** Start a new internal agent from a template, with a name or with none. */
  startInternal(templateId: string, name: string | null): AgentId {
    const template = this.template(templateId);
    const id = newId();
    if (name != null) this.refuseNameForSpecOwner(name.trim(), id);
    this.save([...this.stored, { id, kind: "internal", name: name?.trim() ?? null, templateId, templateName: template.name, startedAt: now(), timeline: [], context: [] }]);
    return id;
  }

  /** The template an internal agent uses now: the one it was started from, as that template is at the time. */
  templateOf(agentId: AgentId): Template {
    const agent = this.stored.find(({ id }) => id === agentId);
    if (agent?.kind !== "internal") throw new UserFacingError("That is not an internal agent.");
    return this.template(agent.templateId);
  }

  /** An internal agent's context, oldest part first. */
  context(agentId: AgentId): ContextPart[] {
    const agent = this.stored.find(({ id }) => id === agentId);
    return agent?.kind === "internal" ? agent.context : [];
  }

  /** Keep the part of an internal agent's context its run now holds, replacing that part as it grows; each message the run adds is the agent's last activity. */
  keepContextPart(agentId: AgentId, index: number, part: ContextPart): void {
    this.update(agentId, (agent) => {
      if (agent.kind !== "internal") return agent;
      const added = part.messages.length > (agent.context[index]?.messages.length ?? 0);
      const context = [...agent.context];
      context[index] = part;
      return added ? activeNow({ ...agent, context }) : { ...agent, context };
    });
  }

  // Templates.

  addTemplate(template: Template): void {
    this.templates.save([...this.templates.read(), template]);
  }

  changeTemplate(template: Template): void {
    this.templates.save(this.templates.read().map((kept) => (kept.id === template.id ? template : kept)));
  }

  /** Remove a template, refused while an internal agent that is not archived was started from it, naming each such agent. */
  removeTemplate(templateId: string): void {
    const template = this.template(templateId);
    const users = this.agentViews().filter((agent) => agent.kind === "internal" && !agent.archived && agent.template?.id === templateId);
    if (users.length > 0) {
      throw new UserFacingError(`“${template.name}” cannot be removed while ${users.length === 1 ? "this agent was" : "these agents were"} started from it and ${users.length === 1 ? "is" : "are"} not archived: ${users.map((user) => `“${agentLabel(user)}”`).join(", ")}.`);
    }
    this.templates.save(this.templates.read().filter(({ id }) => id !== templateId));
  }

  // Archiving.

  /**
   * Archive an agent that has a name, noting when on its timeline. It keeps
   * its name, which another agent may then take; a later use of its session
   * or id is a new agent's.
   */
  archive(agentId: AgentId): void {
    const agent = this.agent(agentId);
    if (agent == null || agent.name == null) throw new UserFacingError("Only an agent that has a name can be archived.");
    if (agent.archived) return;
    this.letIn.delete(agentId);
    this.asking.delete(agentId);
    for (const [given, holder] of this.wentOnAs) if (holder === agentId) this.wentOnAs.delete(given);
    for (const connection of this.connections.values()) connection.sessionless.delete(agentId);
    this.update(agentId, (kept) => ({ ...kept, timeline: [...kept.timeline, { kind: AgentEventKind.Archived, at: now() }] }));
    // A session still connected is a new coding agent with no name from now on.
    const archived = this.stored.find(({ id }) => id === agentId);
    if (archived?.kind === "coding" && archived.session != null && [...this.connections.values()].some(({ session }) => session === archived.session)) {
      this.unnamedOfSession(archived.session);
      this.changed();
    }
    for (const listener of this.archivedListeners) listener(agentId);
  }

  /**
   * Restore an archived agent, noting when on its timeline, refused while an
   * agent in use has its name: it comes back with its name and its context,
   * and a coding agent with its session too unless another agent that is not
   * archived has that session, in which case it is known by its id from then
   * on. A restored coding agent whose session is connected now is asked
   * about, as when its session connects again. Its threads and the modules it
   * was the agent of are not given back.
   */
  restore(agentId: AgentId): void {
    const kept = this.stored.find(({ id }) => id === agentId);
    if (kept == null || !isArchived(kept.timeline)) throw new UserFacingError("That agent is not archived.");
    const holder = kept.name == null ? null : this.holderOf(kept.name, agentId);
    if (holder != null) throw new UserFacingError(`“${this.label(agentId)}” cannot be restored while “${agentLabel(holder)}” has its name: archive that agent first.`);
    const restored = { kind: AgentEventKind.Restored, at: now() };
    const session = kept.kind === "coding" ? kept.session : null;
    if (session != null && this.namedOfSession(session) != null) {
      this.update(agentId, (agent) => ({ ...agent, timeline: [...agent.timeline, restored], ...(agent.kind === "coding" ? { session: null } : {}) }));
      return;
    }
    if (session != null && this.unnamedSessions.has(session)) {
      // The session's connection was a new coding agent with no name; it is this agent again, asked about as when its session connects again.
      this.unnamedSessions.delete(session);
      this.asking.add(agentId);
    }
    this.update(agentId, (agent) => ({ ...agent, timeline: [...agent.timeline, restored] }));
  }
}
