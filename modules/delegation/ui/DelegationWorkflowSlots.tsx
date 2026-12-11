"use client";

import { Button, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useMemo, useState } from "react";

import { labelOfId } from "agents";
import { ContextDialog, NameField, useAgents } from "agents/ui";
import { type ThreadPlace, threadKey } from "cascades";
import { useCascade } from "cascades/ui";
import { attempt } from "components/notices";
import { howLongAgo } from "lib/elapsed";
import { type ThreadSendProps, useThreadAllowed, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import { choicesFor } from "./choices";
import { useDelegation } from "./context";
import { ReviewRequestButton } from "./ReviewRequest";
import SendChoice, { openSendChoice } from "./SendChoice";
import { WaitControls } from "./ThreadList";
import WorkingSign from "./WorkingSign";

/**
 * Under a register's header: the agent work sign and the ways to ask for the
 * register to be updated or reviewed and, from a complete register, for every
 * stage building on it that may be asked to be updated, in one step. Each
 * ask opens a thread of its own on the register it asks for.
 */
const RegisterAsks = observer(function RegisterAsks({ register }: { register: string }) {
  const { client, view, shownScopeId, scopeStore } = useDelegation();
  const agents = useAgents().view;
  const allowed = useThreadAllowed();
  const store = scopeStore(shownScopeId);
  if (store == null) return null;
  const asks = allowed(null) ? view.asks.find((entry) => entry.scopeId === shownScopeId && entry.register === register) : undefined;
  const choices = (asked: string) => choicesFor(agents, view, store, { scopeId: shownScopeId, register: asked, threadId: null });
  const parts: ReactNode[] = [
    ...(asks?.update === true
      ? [<SendChoice key="update" label="Ask to update" variant="outlined" choices={choices(register)} onSend={(to) => attempt(() => client.askToUpdate(shownScopeId, [register], to), "The update could not be asked for.")} />]
      : []),
    ...(asks?.review === true ? [<ReviewRequestButton key="review" scopeId={shownScopeId} register={register} threadId={null} of="everything" label="Ask to review" />] : []),
    ...(asks != null && asks.updateAfter.length > 0
      ? [
          <SendChoice
            key="update after"
            label={`Ask to update ${asks.updateAfter.map((later) => store.registerLabel(later)).join(", ")}`}
            variant="outlined"
            choices={choices(asks.updateAfter[0]!)}
            onSend={(to) => attempt(() => client.askToUpdate(shownScopeId, asks.updateAfter, to), "The updates could not be asked for.")}
          />,
        ]
      : []),
  ];
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
      <WorkingSign place={{ kind: "register", scopeId: shownScopeId, register }} />
      {parts}
    </Stack>
  );
});

/**
 * The Review request of an open thread that is not parked and has anything
 * to review: "Ask to review" before its first Review answer; once it has
 * one, "Review what changed" and "Review everything".
 */
const ThreadReview = observer(function ThreadReview({ place, register }: { place: ThreadPlace; register: string }) {
  const { view } = useDelegation();
  const cascade = useCascade(place);
  const review = view.threadReviews[threadKey(place)];
  if (cascade?.parked != null || review == null) return null;
  if (!review.answered) return <ReviewRequestButton scopeId={place.scopeId} register={register} threadId={place.threadId} of="everything" label="Ask to review" variant="text" />;
  const changed = review.parts.reduce((sum, part) => sum + part.changed, 0);
  return (
    <>
      <ReviewRequestButton scopeId={place.scopeId} register={register} threadId={place.threadId} of="what changed" label="Review what changed" disabled={changed === 0} variant="text" />
      <ReviewRequestButton scopeId={place.scopeId} register={register} threadId={place.threadId} of="everything" label="Review everything" variant="text" />
    </>
  );
});

/**
 * Under an open thread's state: while it waits for an agent, since when,
 * which agent has it and since when, or that no agent has it, with the ways
 * to act on it; its Review request; a way to see the context of each
 * internal agent that had it; and a way to name the internal agent started
 * in it while it has no name.
 */
const ThreadWaiting = observer(function ThreadWaiting({ threadId }: { threadId: string }) {
  const { view, shownScopeId, scopeStore } = useDelegation();
  const agents = useAgents().view.agents;
  const allowed = useThreadAllowed()(threadId);
  const [context, setContext] = useState<string | null>(null);
  const thread = scopeStore(shownScopeId)?.threads.find(({ id }) => id === threadId);
  if (thread == null || thread.resolution != null) return null;
  const waiting = view.waiting.find(({ scopeId, thread: waited }) => scopeId === shownScopeId && waited.id === threadId);
  const key = threadKey({ scopeId: shownScopeId, threadId });
  const internal = [...new Set(view.threadAgents[key] ?? [])].flatMap((agentId) => agents.filter((agent) => agent.id === agentId && agent.kind === "internal"));
  const unnamed = agents.find((agent) => agent.kind === "internal" && agent.name == null && !agent.archived && view.startedIn[agent.id]?.scopeId === shownScopeId && view.startedIn[agent.id]?.threadId === threadId);
  return (
    <Stack spacing={0.5}>
      {waiting != null && <WaitControls waiting={waiting} />}
      {(allowed || internal.length > 0) && (
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap" }}>
          {allowed && <ThreadReview place={{ scopeId: shownScopeId, threadId }} register={thread.register} />}
          {internal.map((agent) => (
            <Button key={agent.id} size="small" onClick={() => setContext(agent.id)}>
              Context of “{labelOfId(agents, agent.id)}”
            </Button>
          ))}
        </Stack>
      )}
      {unnamed != null && <NameField agent={unnamed} />}
      {context != null && <ContextDialog agentId={context} topic={key} onClose={() => setContext(null)} />}
    </Stack>
  );
});

/** Under a message from the spec owner that set the thread waiting, that it was withdrawn from waiting and when. */
const MessageNotes = observer(function MessageNotes({ threadId, messageId }: { threadId: string; messageId: string }) {
  const { view, shownScopeId } = useDelegation();
  const withdrawn = view.withdrawn.find((note) => note.scopeId === shownScopeId && note.threadId === threadId && note.messageId === messageId);
  if (withdrawn == null) return null;
  return (
    <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5 }}>
      Withdrawn from waiting for an agent {howLongAgo(withdrawn.at)}
    </Typography>
  );
});

/** Where a thread's send button sends, as its key names it. */
const sendPlace = ({ register, unitId, threadId }: Pick<ThreadSendProps, "register" | "unitId" | "threadId">) => `${register} ${unitId ?? ""} ${threadId ?? ""}`;

/** The thread's send button: it sends the message and assigns the thread to the agent chosen, the one it goes to first leading, or to none. */
const ThreadSend = observer(function ThreadSend({ label, disabled, ...props }: ThreadSendProps & { label: string; disabled: boolean }) {
  const delegation = useDelegation();
  const allowed = useThreadAllowed();
  const agents = useAgents().view;
  const store = delegation.scopeStore(delegation.shownScopeId);
  if (store == null) return null;
  return (
    <SendChoice
      label={label}
      place={sendPlace(props)}
      disabled={disabled || !allowed(props.threadId)}
      choices={choicesFor(agents, delegation.view, store, { scopeId: delegation.shownScopeId, register: props.register, threadId: props.threadId })}
      onSend={(to) => attempt(() => delegation.withAssignment(to, props.send), "The message could not be sent.")}
    />
  );
});

/** The "Unpark" button of a parked thread that does not unpark directly: it asks the agent chosen to unpark it. */
export const AskToUnpark = observer(function AskToUnpark({ place }: { place: ThreadPlace }) {
  const delegation = useDelegation();
  const agents = useAgents().view;
  const store = delegation.scopeStore(place.scopeId);
  const thread = store?.threads.find(({ id }) => id === place.threadId);
  if (store == null || thread == null) return null;
  return (
    <SendChoice
      label="Unpark"
      variant="outlined"
      choices={choicesFor(agents, delegation.view, store, { scopeId: place.scopeId, register: thread.register, threadId: place.threadId })}
      onSend={(to) => attempt(() => delegation.client.askToUnpark(place.scopeId, place.threadId, to), "The unparking could not be asked for.")}
    />
  );
});

/** A send button for a message written elsewhere, such as while going through a cascade: it sends `text` in the thread and assigns it to the agent chosen. */
export const SendInThread = observer(function SendInThread({ place, text, onSent }: { place: ThreadPlace; text: string; onSent: () => void }) {
  const delegation = useDelegation();
  const agents = useAgents().view;
  const store = delegation.scopeStore(place.scopeId);
  const thread = store?.threads.find(({ id }) => id === place.threadId);
  if (store == null || thread == null) return null;
  return (
    <SendChoice
      label="Send"
      disabled={text.trim().length === 0}
      choices={choicesFor(agents, delegation.view, store, { scopeId: place.scopeId, register: thread.register, threadId: place.threadId })}
      onSend={(to) =>
        attempt(async () => {
          await delegation.withAssignment(to, () => store.replyAsSpecOwner(place.threadId, text));
          onSent();
        }, "The message could not be sent.")
      }
    />
  );
});

/**
 * Delegation's parts of the workflow's register, unit, thread and message
 * views, filled in the slots the workflow leaves for other modules; whom
 * each open thread waits for; and who wrote each message, as the spec owner
 * reads each agent now. Nothing shows in a preview of an earlier state.
 */
export default function DelegationWorkflowSlots({ children }: { children: ReactNode }) {
  const delegation = useDelegation();
  const agents = useAgents().view.agents;
  const slots = useMemo<WorkflowSlots>(() => {
    const labelOf = (agentId: string) => labelOfId(agents, agentId);
    // Whom each open thread waits for: the agent that has it; else the spec owner, whatever its last message.
    const threadWaits = new Map<string, { forSpecOwner: boolean; who: string }>();
    for (const { id } of delegation.scopes) {
      for (const thread of delegation.scopeStore(id)?.threads ?? []) {
        if (thread.resolution == null && thread.messages.at(-1)?.author.kind === "person") threadWaits.set(thread.id, { forSpecOwner: true, who: "Waits for you" });
      }
    }
    for (const { thread, holder } of delegation.view.waiting) {
      threadWaits.set(thread.id, holder == null ? { forSpecOwner: true, who: "Waits for you to assign it" } : { forSpecOwner: false, who: `“${labelOf(holder.agentId)}” has it` });
    }
    return {
      register: ({ register, preview }) => (preview ? null : <RegisterAsks register={register} />),
      unit: ({ unitId, preview }) => (preview ? null : <WorkingSign place={{ kind: "unit", scopeId: delegation.shownScopeId, unitId }} />),
      thread: ({ threadId, preview }) => (preview ? null : <ThreadWaiting threadId={threadId} />),
      message: ({ threadId, messageId, preview }) => (preview ? null : <MessageNotes threadId={threadId} messageId={messageId} />),
      threadWaits,
      agentLabel: labelOf,
      send: {
        render: (props) => <ThreadSend {...props} />,
        // The send key opens the choice of whom to send to, as the button does, the agent the thread goes to first leading.
        submit: async (props) => {
          openSendChoice(sendPlace(props));
        },
      },
    };
  }, [delegation, agents]);
  return <workflowSlotsContext.Provider value={slots}>{children}</workflowSlotsContext.Provider>;
}
