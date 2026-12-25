import { type AgentEvent, AgentEventKind, type AgentId, type ConnectionDetails, isArchived, type StoredAgent } from "./record";
import type { Template, TemplateView } from "./templates";

/** An agent as the page and other modules see it. */
export interface AgentView {
  id: AgentId;
  kind: "internal" | "coding";
  name: string | null;
  /** Tells the agent apart from every other agent, shown while it has no name. */
  identifier: string;
  archived: boolean;
  /** When it was named or, for an internal agent, started; null for one with no name yet, which the project does not keep. */
  keptSince: string | null;
  /** When it last did something in the project, to within a minute; until then when it was named or started, and for one with no name yet when its session connected. */
  lastActiveAt: string;
  /** Each time it was archived or restored, oldest first. */
  timeline: AgentEvent[];
  /** For an internal agent: the template it was started from. */
  template: { id: string; name: string } | null;
  /** For a coding agent: whether a connection of it is open now. */
  connected: boolean;
  /** For a coding agent: whether the spec owner let it in since it last named itself or its session last connected. */
  letIn: boolean;
  /** For a coding agent: whether the spec owner is asked now whether to let it in, or to archive it so that another coding agent has its name. */
  askingToLetIn: boolean;
  /** For a coding agent not connected: the coding agent that gave itself this agent's name and asks for it, and what its connection tells; null while none asks. */
  nameRequest: { askerId: AgentId; details: ConnectionDetails } | null;
  /** For a coding agent: what its connection tells, or last told, of it. */
  details: ConnectionDetails | null;
  /** For a coding agent: the id of its session, to resume it, when this computer kept it; null otherwise. */
  session: string | null;
  /** The project can send a message into its session: always for an internal agent; for a coding agent, while it is connected through a coding tool that lets it. */
  reachable: boolean;
}

/** How the spec owner answers a coding agent that asks for the name of a coding agent not connected. */
export enum NameRequestAnswer {
  /** Both stay as they are. */
  Refuse = "refuse",
  /** The agent not connected is archived; the asker takes its name as a new agent. */
  Archive = "archive",
  /** The asker goes on as the agent not connected: its id, its name and its work, from the asker's session. */
  GoOnAs = "go on as",
}

/** The agents and the spec owner's templates, as the page sees them. */
export interface AgentsView {
  agents: AgentView[];
  /** The agents kept for the project's other imports, each once, without those the project has now: only to name an agent where the project's history shows a state from there. */
  ofOtherImports: AgentIdentity[];
  templates: TemplateView[];
}

export const EMPTY_AGENTS_VIEW: AgentsView = { agents: [], ofOtherImports: [], templates: [] };

/** The part of an agent's id that tells it apart from every other agent. */
export const identifierOf = (id: AgentId): string => id.replace(/-/g, "").slice(0, 8);

/** A time as an agent's timeline shows it: the local date and time, to the second. */
export function eventTime(at: string): string {
  const time = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}:${two(time.getSeconds())}`;
}

/** An event of an agent's timeline as the spec owner reads it, such as "archived 2026-12-06 14:02:03". */
export const eventLabel = (event: AgentEvent): string => `${event.kind === AgentEventKind.Archived ? "archived" : "restored"} ${eventTime(event.at)}`;

/** How an agent's timeline begins, such as "named 2026-12-06 14:02:03", or "started …" for an internal agent; null for one with no name yet. */
export const keptSinceLabel = ({ kind, keptSince }: AgentView): string | null => (keptSince == null ? null : `${kind === "internal" ? "started" : "named"} ${eventTime(keptSince)}`);

/** What tells the spec owner which agent one is. */
export type AgentIdentity = Pick<AgentView, "id" | "name" | "identifier" | "archived" | "timeline" | "template">;

/** What a kept agent tells of which it is, an internal one's template by the name it has in `templates`, or had when the agent was started once it is removed. */
export function identityOf(agent: StoredAgent, templates: readonly Template[]): AgentIdentity {
  return {
    id: agent.id,
    name: agent.name,
    identifier: identifierOf(agent.id),
    archived: isArchived(agent.timeline),
    timeline: agent.timeline,
    template: agent.kind === "internal" ? { id: agent.templateId, name: templates.find(({ id }) => id === agent.templateId)?.name ?? agent.templateName } : null,
  };
}

/**
 * An agent as the spec owner reads it wherever it appears: by its name,
 * with when it was archived while it is; or, while it has no name, marked
 * as unnamed, with its identifier and, for an internal agent, its
 * template's name. Agents in use never share a name, and archived agents
 * that share one were archived at different times.
 */
export function agentLabel(agent: AgentIdentity): string {
  if (agent.name != null) return agent.archived ? `${agent.name} (${eventLabel(agent.timeline.at(-1)!)})` : agent.name;
  return `Unnamed agent ${agent.identifier}${agent.template == null ? "" : ` · ${agent.template.name}`}`;
}

/** Names that differ only by the case of their letters count as the same. */
export const sameName = (left: string, right: string): boolean => left.toLocaleLowerCase() === right.toLocaleLowerCase();

/** The agent with an id, labelled as the spec owner reads it; "An agent" for an id no agent of the open project has. */
export function labelOfId(agents: readonly AgentIdentity[], id: AgentId): string {
  const agent = agents.find((candidate) => candidate.id === id);
  return agent == null ? "An agent" : agentLabel(agent);
}

/** The same where the project's history shows the agent, as in the list of steps and in a preview: one the project has now, else one kept for another import in place of it. */
export const labelInHistory = ({ agents, ofOtherImports }: AgentsView, id: AgentId): string => labelOfId([...agents, ...ofOtherImports], id);
