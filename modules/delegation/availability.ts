import type { AgentId } from "agents/record";
import type { AgentView } from "agents/view";
import type { ThreadPlace } from "cascades";

/** Whether an agent can be assigned any thread: it has a name and is not archived, a coding agent whether or not it is connected. */
export const availableForEveryThread = (agent: AgentView): boolean => agent.name != null && !agent.archived;

/** What decides whether an agent can take a thread, apart from the agent. */
export interface TakeContext {
  /** The thread, or null for one the assignment opens. */
  thread: ThreadPlace | null;
  /** Why the thread's register is closed to its work now; null while it is open. */
  closed: string | null;
  /** The thread each internal agent was started in. */
  startedIn: Readonly<Record<AgentId, ThreadPlace>>;
}

/**
 * Why an agent cannot take a thread now; null when it can. An internal
 * agent that has no name is available for the thread it was started in
 * only; and a thread can be assigned only while its register is open to its
 * work.
 */
export function whyCannotTake(agent: AgentView, context: TakeContext): string | null {
  if (agent.archived) return "It is archived.";
  if (agent.name == null) {
    if (agent.kind === "coding") return "It has no name yet.";
    const started = context.startedIn[agent.id];
    if (context.thread == null || started == null || started.scopeId !== context.thread.scopeId || started.threadId !== context.thread.threadId) {
      return "It was started for another thread and has no name.";
    }
  }
  return context.closed;
}
