import type { AgentId } from "agents/record";
import type { AgentView } from "agents/view";
import { type NamedThread, type ThreadPlace, threadKey } from "cascades";
import type { UnitText } from "lib/errors";

/** Whether an agent can be assigned any thread: it has a name and is not archived, a coding agent whether or not it is connected. */
export const availableForEveryThread = (agent: AgentView): boolean => agent.name != null && !agent.archived;

/** What decides whether an agent can take a thread, apart from the agent. */
export interface TakeContext {
  /** The thread, or null for one the assignment opens. */
  thread: ThreadPlace | null;
  /** Why the thread's register is closed to its work now; null while it is open. */
  closed: string | UnitText | null;
  /** The thread each internal agent was started in. */
  startedIn: Readonly<Record<AgentId, ThreadPlace>>;
  /** Whether the assignment is for work, any ask but a Review request, which puts the agent on the thread's list of workers. */
  forWork: boolean;
  /** The thread each agent works on: the open thread that is not parked whose list of workers holds it. */
  workingOn: Readonly<Record<AgentId, NamedThread>>;
}

/**
 * Why an agent cannot take a thread now; null when it can. An internal
 * agent that has no name is available for the thread it was started in
 * only; an agent working on a thread is assigned another thread for work
 * only once it is off that thread's list of workers, as an agent works on
 * one thread at a time; and a thread can be assigned only while its
 * register is open to its work.
 */
export function whyCannotTake(agent: AgentView, context: TakeContext): string | UnitText | null {
  if (agent.archived) return "It is archived.";
  if (agent.name == null) {
    if (agent.kind === "coding") return "It has no name yet.";
    const started = context.startedIn[agent.id];
    if (context.thread == null || started == null || started.scopeId !== context.thread.scopeId || started.threadId !== context.thread.threadId) {
      return "It was started for another thread and has no name.";
    }
  }
  const working = context.forWork ? context.workingOn[agent.id] : undefined;
  if (working != null && (context.thread == null || threadKey(working) !== threadKey(context.thread))) {
    return `It works on “${working.label}”, and an agent works on one thread at a time: take it off that thread's workers first.`;
  }
  return context.closed;
}
