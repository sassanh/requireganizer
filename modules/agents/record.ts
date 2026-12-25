import { isRecord, isTime } from "lib/json";

/** An agent, by the id the Agents module gives it, which it keeps until it is archived and after. */
export type AgentId = string;

/** What a coding agent's connection tells of it. */
export interface ConnectionDetails {
  /** Its coding tool's name, such as "claude-code"; null when the tool gave none. */
  tool: string | null;
  toolVersion: string | null;
  /** The computer it connects from. */
  host: string | null;
  /** Its coding tool tells no session, so the agent is known by the id the system gives it. */
  sessionless: boolean;
  /** Its coding tool lets the project send a message into its session. */
  reachable: boolean;
}

/** What one part of an internal agent's context is about, as the module that ran it names it. */
export interface ContextTopic {
  /** The same for every part about the same thing, such as a thread. */
  key: string;
  label: string;
}

/**
 * One run of an internal agent: what it was asked, what it did and what
 * its AI provider returned, as the messages of its conversation. The
 * agent's context is all its parts' messages, in order.
 */
export interface ContextPart {
  topic: ContextTopic;
  from: string;
  /** Null while the run goes on. */
  until: string | null;
  messages: unknown[];
}

/** What happens to an agent's use: the spec owner archives it or restores it. */
export enum AgentEventKind {
  Archived = "archived",
  Restored = "restored",
}

/** One archiving or restoring of an agent, and when. */
export interface AgentEvent {
  kind: AgentEventKind;
  at: string;
}

/** An agent as the project keeps it. A coding agent is kept once it has a name. */
export type StoredAgent =
  | {
      id: AgentId;
      kind: "internal";
      name: string | null;
      templateId: string;
      /** The template's name when the agent was started, shown should the template be removed once the agent is archived. */
      templateName: string;
      startedAt: string;
      /** When it last did something in the project since it was started; left out until it did. */
      lastActiveAt?: string;
      /** Each time it was archived or restored, oldest first. */
      timeline: AgentEvent[];
      context: ContextPart[];
    }
  | {
      id: AgentId;
      kind: "coding";
      name: string;
      /** The hash of the session its coding tool tells; null for a sessionless coding agent, known by its id. */
      session: string | null;
      namedAt: string;
      /** When it last did something in the project since it was named; left out until it did. */
      lastActiveAt?: string;
      /** Each time it was archived or restored, oldest first. */
      timeline: AgentEvent[];
      /** What its connection last told of it. */
      details: ConnectionDetails | null;
    };

/** An agent is archived from the time it was last archived until it is restored. */
export const isArchived = (timeline: readonly AgentEvent[]): boolean => timeline.at(-1)?.kind === AgentEventKind.Archived;

/** Since when the project keeps an agent: from when it was named or, for an internal agent, started. */
export const keptSince = (agent: StoredAgent): string => (agent.kind === "internal" ? agent.startedAt : agent.namedAt);

/** When an agent was last active: when it last did something in the project, else since when the project keeps it. */
export const lastActivityOf = (agent: StoredAgent): string => agent.lastActiveAt ?? keptSince(agent);

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

function detailsOf(value: unknown): ConnectionDetails | null {
  if (!isRecord(value) || !textOrNull(value.tool) || !textOrNull(value.toolVersion) || !textOrNull(value.host)) return null;
  if (typeof value.sessionless !== "boolean" || typeof value.reachable !== "boolean") return null;
  return { tool: value.tool, toolVersion: value.toolVersion, host: value.host, sessionless: value.sessionless, reachable: value.reachable };
}

function partOf(value: unknown): ContextPart | null {
  if (!isRecord(value) || !isRecord(value.topic) || !text(value.topic.key) || !text(value.topic.label)) return null;
  if (!isTime(value.from) || (value.until !== null && !isTime(value.until)) || !Array.isArray(value.messages)) return null;
  return { topic: { key: value.topic.key, label: value.topic.label }, from: value.from, until: value.until, messages: value.messages };
}

function eventOf(value: unknown): AgentEvent | null {
  if (!isRecord(value) || !isTime(value.at)) return null;
  if (value.kind === AgentEventKind.Archived) return { kind: AgentEventKind.Archived, at: value.at };
  if (value.kind === AgentEventKind.Restored) return { kind: AgentEventKind.Restored, at: value.at };
  return null;
}

function timelineOf(value: unknown): AgentEvent[] | null {
  if (!Array.isArray(value)) return null;
  const events = value.map(eventOf);
  return events.every((event) => event != null) ? events : null;
}

function agentOf(value: unknown): StoredAgent | null {
  const timeline = isRecord(value) ? timelineOf(value.timeline) : null;
  if (!isRecord(value) || !text(value.id) || timeline == null) return null;
  const activity = isTime(value.lastActiveAt) ? { lastActiveAt: value.lastActiveAt } : {};
  if (value.kind === "internal") {
    if (!textOrNull(value.name) || !text(value.templateId) || !text(value.templateName) || !isTime(value.startedAt) || !Array.isArray(value.context)) return null;
    return {
      id: value.id,
      kind: "internal",
      name: value.name,
      templateId: value.templateId,
      templateName: value.templateName,
      startedAt: value.startedAt,
      ...activity,
      timeline,
      context: value.context.flatMap((part) => partOf(part) ?? []),
    };
  }
  if (value.kind === "coding") {
    if (!text(value.name) || !textOrNull(value.session) || !isTime(value.namedAt)) return null;
    return { id: value.id, kind: "coding", name: value.name, session: value.session, namedAt: value.namedAt, ...activity, timeline, details: detailsOf(value.details) };
  }
  return null;
}

/** The agents a project's record keeps; an entry that cannot be read is left out, as is one with the id of an agent before it, since an id names one agent. */
export function parseStoredAgents(value: unknown): StoredAgent[] {
  if (!isRecord(value) || !Array.isArray(value.agents)) return [];
  const agents = new Map<AgentId, StoredAgent>();
  for (const entry of value.agents) {
    const agent = agentOf(entry);
    if (agent != null && !agents.has(agent.id)) agents.set(agent.id, agent);
  }
  return [...agents.values()];
}

/**
 * The sessionless coding agents the spec owner let in, by id, as a project's
 * record keeps them; none for a record from before it kept them.
 */
export function parseLetIn(value: unknown): AgentId[] {
  if (!isRecord(value) || !Array.isArray(value.letIn)) return [];
  return value.letIn.filter(text);
}

/**
 * The agents as a project's record keeps them, with the sessionless coding
 * agents among them that the spec owner let in.
 */
export const storedAgentsRecord = (agents: readonly StoredAgent[], letIn: readonly AgentId[]): unknown => ({ agents, letIn });

/**
 * What an export holds of the agents a project's record keeps: every agent,
 * archived or not, with the sessionless coding agents the spec owner let in,
 * so the threads, cascades and assignments that name an agent still name one
 * after an import; null when the record keeps none. It leaves out when each
 * was last active, so an agent reading the project changes no export of it.
 */
export function exportedAgents(value: unknown): unknown {
  const agents = parseStoredAgents(value).map(({ lastActiveAt: _lastActiveAt, ...agent }) => agent);
  return agents.length === 0 ? null : storedAgentsRecord(agents, parseLetIn(value));
}
