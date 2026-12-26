import { type AgentId, agentLabel, type AgentsView, type TemplateView } from "agents";
import { threadKey } from "cascades";
import type { Store } from "store";

import { availableForEveryThread, type TakeContext, whyCannotTake } from "./availability";
import type { DelegationView } from "./host";
import { lastChanger } from "./lastChanges";

/** An agent the spec owner may assign a thread to, with why it cannot take the thread, if it cannot. */
export interface AgentChoice {
  id: AgentId;
  label: string;
  problem: string | null;
}

/** A template a new internal agent can be started from to take the thread, with why none can, if none can. */
export interface TemplateChoice {
  id: string;
  name: string;
  problem: string | null;
}

/**
 * Whom a thread can be assigned to: in one step, the agent it goes to
 * first, then the agent of its module; and, when the spec owner asks for
 * more, every other agent and a new internal agent from each template.
 * `suggested` is the one it goes to first, null for none.
 */
export interface Choices {
  suggested: AgentChoice | null;
  offered: AgentChoice[];
  others: AgentChoice[];
  templates: TemplateChoice[];
}

/** Where a thread is, or is to be: its module and register, the unit it is to be on, if any, and the thread once it is open. */
export interface ChoicePlace {
  scopeId: string;
  register: string;
  threadId: string | null;
  unitId?: string | null;
}

/** Which agent a thread goes to first: for a message, or for a Review request. */
export type Track = "send" | "review";

/**
 * The agent a thread at a place goes to first on a track, falling back to
 * the agent of its module; null for none. A message opening a thread goes
 * first to the agent that last changed the unit it is to be on or an item of
 * its register.
 */
export function firstAgent(view: DelegationView, place: ChoicePlace, track: Track): AgentId | null {
  const given =
    place.threadId != null
      ? view.defaults[threadKey({ scopeId: place.scopeId, threadId: place.threadId })]?.[track]
      : track === "send"
        ? lastChanger(view.lastChanges, place.scopeId, place.register, place.unitId ?? null)
        : null;
  return given ?? view.scopeAgents[place.scopeId] ?? null;
}

/** The agents a thread at a place can be assigned to on a track, the one it goes to first leading, after the first of `preferred` that can take it, each with why it cannot take it, if it cannot. */
export function choicesFor(agents: AgentsView, view: DelegationView, store: Store, place: ChoicePlace, track: Track = "send", preferred: readonly AgentId[] = []): Choices {
  const context: TakeContext = {
    thread: place.threadId == null ? null : { scopeId: place.scopeId, threadId: place.threadId },
    closed: store.workflow.isRegister(place.register) ? store.threadClosed(place.threadId, place.register, place.threadId == null ? "new threads" : "assignment") : null,
    startedIn: view.startedIn,
    forWork: track !== "review",
    workingOn: view.workingOn,
  };
  const choice = (id: AgentId): AgentChoice | null => {
    const agent = agents.agents.find((candidate) => candidate.id === id);
    if (agent == null) return null;
    const problem = whyCannotTake(agent, context);
    return { id, label: agentLabel(agent), problem: problem == null ? null : String(problem) };
  };
  const preferredId = preferred.find((id) => choice(id)?.problem === null);
  const offeredIds = [...new Set([preferredId, firstAgent(view, place, track), view.scopeAgents[place.scopeId]].filter((id): id is AgentId => id != null))];
  const offered = offeredIds.flatMap((id) => choice(id) ?? []);
  const startedHere = (id: AgentId) => {
    const started = view.startedIn[id];
    return started != null && place.threadId != null && started.scopeId === place.scopeId && started.threadId === place.threadId;
  };
  const others = agents.agents
    .filter((agent) => !offeredIds.includes(agent.id) && (availableForEveryThread(agent) || (agent.kind === "internal" && agent.name == null && !agent.archived && startedHere(agent.id))))
    .flatMap((agent) => choice(agent.id) ?? []);
  const templates = agents.templates.map((template: TemplateView) => ({ id: template.id, name: template.name, problem: context.closed == null ? null : String(context.closed) }));
  return { suggested: offered[0] ?? null, offered, others, templates };
}

/** How many agents are available for every thread. */
export const availableCount = (agents: AgentsView): number => agents.agents.filter(availableForEveryThread).length;
