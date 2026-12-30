"use client";

import { observer } from "mobx-react-lite";
import type { ReactNode } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import type { ThreadPlace } from "cascades";

import { useDelegation } from "./context";

/** Why nothing more is asked of an agent in a thread now: an agent has it, and a thread has one agent at a time; null while none has it, or for no thread. */
export function useWhyNotAsk(place: ThreadPlace | null): string | null {
  const { view } = useDelegation();
  const { agents } = useAgents().view;
  const holder = place == null ? null : (view.waiting.find(({ scopeId, thread }) => scopeId === place.scopeId && thread.id === place.threadId)?.holder ?? null);
  return holder == null ? null : `“${labelOfId(agents, holder.agentId)}” has this thread. Stop it first to ask for this.`;
}

/** What another module shows of a way to ask an agent for something in a thread, given why nothing is asked there now. */
export const WhyNotAsk = observer(function WhyNotAsk({ place, show }: { place: ThreadPlace; show: (why: string | null) => ReactNode }) {
  return show(useWhyNotAsk(place));
});
