"use client";

import { Box, Button, Chip, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { labelInHistory, labelOfId } from "agents";
import { ContextDialog, NameField, useAgents } from "agents/ui";
import { parseThreadKey, type ThreadPlace, threadKey } from "cascades";
import { useCascade, useCascades } from "cascades/ui";
import { attempt } from "components/notices";
import { howLongAgo } from "lib/elapsed";
import { type ThreadSendProps, useThreadAllowed, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import { messageAsks } from "../annotations";
import { choicesFor } from "../choices";
import type { ThreadReviewView } from "../host";
import { chosenReview } from "../reviewChoice";
import AskCard from "./AskCard";
import { AutoAssignStopped } from "./AutoAssign";
import { type DelegationPageValue, useDelegation } from "./context";
import { provideThreadReview, type ReviewedRegister } from "./reviewOpeners";
import { ReviewAssignButton, ReviewMenuButton, ReviewPanel, ReviewRequestButton } from "./ReviewRequest";
import SendChoice, { openSendChoice } from "./SendChoice";
import { RegisterOpenThreads } from "./ThreadCount";
import { WaitRow } from "./ThreadList";
import { useWhyNotAsk } from "./WhyNotAsk";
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
            note={asks.updateAfter.length === 1 ? undefined : `The agent gets “${store.registerLabel(asks.updateAfter[0]!)}”. The other threads wait for you to assign them.`}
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

/** The Review request a thread's Review panel opened on one register asks for at first. */
const reviewAt = (review: ThreadReviewView, { scopeId, register }: ReviewedRegister) => chosenReview(review, { scopeId, registers: [register] });

/**
 * The Review request of an open thread that is neither parked nor frozen and has anything
 * to review: "Ask to review" before its first Review answer; once it has
 * one, "Review what changed" and "Review everything"; off while an agent
 * has the thread. While it shows, its
 * panel can be opened from elsewhere with one register chosen, such as from
 * the cascade's front: a review of what changed while units there changed
 * since they were last reviewed, else of everything.
 */
const ThreadReview = observer(function ThreadReview({ place, register }: { place: ThreadPlace; register: string }) {
  const { view } = useDelegation();
  const cascades = useCascades();
  const cascade = useCascade(place);
  const review = view.threadReviews[threadKey(place)];
  const whyNot = useWhyNotAsk(place);
  const shown = cascade?.parked == null && cascades.view.frozen[place.threadId] == null && review != null;
  const anchor = useRef<HTMLSpanElement>(null);
  const [asked, setAsked] = useState<ReviewedRegister | null>(null);
  const key = threadKey(place);
  useEffect(() => (shown ? provideThreadReview(parseThreadKey(key), { open: setAsked, count: (at) => reviewAt(review, at).count }) : undefined), [shown, key, review]);
  if (!shown) return null;
  const of = asked == null ? "everything" : reviewAt(review, asked).of;
  const changed = review.parts.reduce((sum, part) => sum + part.changed, 0);
  return (
    <span ref={anchor} style={{ display: "inline-flex" }}>
      {review.answered ? (
        <ReviewMenuButton scopeId={place.scopeId} register={register} threadId={place.threadId} changed={changed} whyNot={whyNot} />
      ) : (
        <ReviewRequestButton scopeId={place.scopeId} register={register} threadId={place.threadId} of="everything" label="Ask to review" whyNot={whyNot} />
      )}
      {asked != null && anchor.current != null && (
        <ReviewPanel
          scopeId={place.scopeId}
          register={register}
          threadId={place.threadId}
          of={of}
          label={!review.answered ? "Ask to review" : of === "what changed" ? "Review what changed" : "Review everything"}
          anchor={anchor.current}
          chosenFirst={asked}
          onClose={() => setAsked(null)}
        />
      )}
    </span>
  );
});

/** The module or the product level holding a thread: the one the page shows when it holds it, as a thread opened away from its register can be another's. */
function scopeOfThread({ scopes, shownScopeId, scopeStore }: Pick<DelegationPageValue, "scopes" | "shownScopeId" | "scopeStore">, threadId: string): string {
  const holds = (scopeId: string) => scopeStore(scopeId)?.threads.some(({ id }) => id === threadId) === true;
  return holds(shownScopeId) ? shownScopeId : (scopes.find(({ id }) => holds(id))?.id ?? shownScopeId);
}

/** Beside an open thread's send button: its Review request, while the spec owner may act on the thread. */
const ThreadReviewBeside = observer(function ThreadReviewBeside({ threadId }: { threadId: string }) {
  const delegation = useDelegation();
  const allowed = useThreadAllowed()(threadId);
  const scopeId = scopeOfThread(delegation, threadId);
  const thread = delegation.scopeStore(scopeId)?.threads.find(({ id }) => id === threadId);
  if (!allowed || thread == null || thread.resolution != null) return null;
  return <ThreadReview place={{ scopeId, threadId }} register={thread.register} />;
});

/**
 * In an open thread's expanded details: while it waits for an agent, since when,
 * which agent has it and since when, or that no agent has it, with the ways
 * to act on it; its list of workers, each of whom the spec owner can take
 * off it; its Review request; a way to see the context of each internal
 * agent that had it; and a way to name the internal agent started in it
 * while it has no name.
 */
const ThreadWaiting = observer(function ThreadWaiting({ threadId }: { threadId: string }) {
  const delegation = useDelegation();
  const { view, scopeStore, client } = delegation;
  const agents = useAgents().view.agents;
  const allowed = useThreadAllowed();
  const [context, setContext] = useState<string | null>(null);
  const threadScope = scopeOfThread(delegation, threadId);
  const thread = scopeStore(threadScope)?.threads.find(({ id }) => id === threadId);
  if (thread == null || thread.resolution != null) return null;
  const waiting = view.waiting.find(({ scopeId, thread: waited }) => scopeId === threadScope && waited.id === threadId);
  const key = threadKey({ scopeId: threadScope, threadId });
  const internal = [...new Set(view.threadAgents[key] ?? [])].flatMap((agentId) => agents.filter((agent) => agent.id === agentId && agent.kind === "internal"));
  const workers = view.workers[key] ?? [];
  const unnamed = agents.find((agent) => agent.kind === "internal" && agent.name == null && !agent.archived && view.startedIn[agent.id]?.scopeId === threadScope && view.startedIn[agent.id]?.threadId === threadId);
  return (
    <Stack spacing={0.5} sx={{ flexGrow: 1, minWidth: 0 }}>
      {(waiting != null || internal.length > 0) && (
        <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          {waiting != null && <WaitRow waiting={waiting} />}
          {internal.map((agent) => (
            <Button key={agent.id} size="small" onClick={() => setContext(agent.id)}>
              Context of “{labelOfId(agents, agent.id)}”
            </Button>
          ))}
        </Stack>
      )}
      {workers.length > 0 && (
        <Stack direction="row" sx={{ alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
          <Typography variant="caption" color="text.secondary">
            Workers
          </Typography>
          {workers.map((agentId) => (
            <Chip
              key={agentId}
              size="small"
              label={labelOfId(agents, agentId)}
              onDelete={allowed(threadId) ? () => attempt(() => client.removeWorker(key, agentId), "The agent could not be taken off the thread's workers.") : undefined}
            />
          ))}
        </Stack>
      )}
      {unnamed != null && <NameField agent={unnamed} />}
      {context != null && <ContextDialog agentId={context} topic={key} onClose={() => setContext(null)} />}
    </Stack>
  );
});

/**
 * Under a message from the spec owner: that auto-assign sent it, for one they
 * did not send themselves; that it was withdrawn from waiting and when, for
 * one that set the thread waiting; for a Review request, that it
 * was cancelled and when, or, while the thread still asks for a review from
 * it, the agent that has it with the way to stop it, or, while no agent has
 * it, the way to give it to one, and the way to cancel it.
 */
const MessageNotes = observer(function MessageNotes({ threadId, messageId }: { threadId: string; messageId: string }) {
  const delegation = useDelegation();
  const agents = useAgents().view.agents;
  const allowed = useThreadAllowed();
  const threadScope = scopeOfThread(delegation, threadId);
  const at = (note: { scopeId: string; threadId: string; messageId: string }) => note.scopeId === threadScope && note.threadId === threadId && note.messageId === messageId;
  const withdrawn = delegation.view.withdrawn.find(at);
  const cancelled = delegation.view.cancelledReviews.find(at);
  const cancellable = delegation.view.openReviewRequests[threadKey({ scopeId: threadScope, threadId })] === messageId && allowed(threadId);
  const waiting = cancellable ? delegation.view.waiting.find((entry) => entry.scopeId === threadScope && entry.thread.id === threadId) : undefined;
  const thread = delegation.scopeStore(threadScope)?.threads.find(({ id }) => id === threadId);
  const automatic = delegation.view.sentByAutoAssign.includes(messageId);
  if (!automatic && withdrawn == null && cancelled == null && !cancellable) return null;
  return (
    <Stack direction="row" sx={{ alignItems: "center", columnGap: 1, flexWrap: "wrap", mt: 0.5 }}>
      {automatic && <Chip size="small" variant="outlined" label="Sent by auto-assign" sx={{ height: 20 }} />}
      {withdrawn != null && (
        <Typography variant="caption" color="text.secondary">
          Withdrawn from waiting for an agent {howLongAgo(withdrawn.at)}
        </Typography>
      )}
      {cancelled != null && (
        <Typography variant="caption" color="text.secondary">
          Review request cancelled {howLongAgo(cancelled.at)}
        </Typography>
      )}
      {cancellable && waiting?.holder != null && (
        <>
          <Typography variant="caption" color="text.secondary">
            “{labelOfId(agents, waiting.holder.agentId)}” has it
          </Typography>
          <Button size="small" onClick={() => attempt(() => delegation.client.stopAgents([waiting.key]), "The agent could not be stopped.")}>
            Stop
          </Button>
        </>
      )}
      {cancellable && waiting?.holder == null && thread != null && <ReviewAssignButton scopeId={threadScope} register={thread.register} threadId={threadId} messageId={messageId} />}
      {cancellable && (
        <Button
          size="small"
          color="error"
          onClick={() => attempt(() => delegation.client.cancelReviewRequest(threadScope, threadId, messageId), "The Review request could not be cancelled.")}
        >
          Cancel Review request
        </Button>
      )}
    </Stack>
  );
});

/** Where a thread's send button sends, as its key names it. */
const sendPlace = ({ register, unitId, threadId }: Pick<ThreadSendProps, "register" | "unitId" | "threadId">) => `${register} ${unitId ?? ""} ${threadId ?? ""}`;

/** The thread's send button: it sends the message and assigns the thread to the agent chosen, the one it goes to first leading, or to none. */
const ThreadSend = observer(function ThreadSend({ label, disabled, ...props }: ThreadSendProps & { label: string; disabled: boolean }) {
  const delegation = useDelegation();
  const allowed = useThreadAllowed();
  const agents = useAgents().view;
  const scopeId = props.threadId == null ? delegation.shownScopeId : scopeOfThread(delegation, props.threadId);
  const store = delegation.scopeStore(scopeId);
  if (store == null) return null;
  return (
    <SendChoice
      label={label}
      place={sendPlace(props)}
      disabled={disabled || !allowed(props.threadId)}
      choices={choicesFor(agents, delegation.view, store, { scopeId, register: props.register, threadId: props.threadId, unitId: props.unitId })}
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
  const agents = useAgents().view;
  const slots = useMemo<WorkflowSlots>(() => {
    // Whom each open thread waits for: the agent that has it; else the spec owner, whatever its last message.
    const threadWaits = new Map<string, { forSpecOwner: boolean; who: string }>();
    for (const { id } of delegation.scopes) {
      for (const thread of delegation.scopeStore(id)?.threads ?? []) {
        if (thread.resolution == null && thread.messages.at(-1)?.author.kind === "person") threadWaits.set(thread.id, { forSpecOwner: true, who: "Waits for you" });
      }
    }
    for (const { thread, holder } of delegation.view.waiting) {
      threadWaits.set(thread.id, holder == null ? { forSpecOwner: true, who: "Waits for you to assign it" } : { forSpecOwner: false, who: `“${labelOfId(agents.agents, holder.agentId)}” has it` });
    }
    // The threads an agent is still to answer, assigned or not, and those still asking for a review, such as one whose reviewer asked something first.
    const unanswered = new Set([...delegation.view.waiting.map(({ thread }) => thread.id), ...Object.keys(delegation.view.openReviewRequests).map((key) => parseThreadKey(key).threadId)]);
    return {
      register: ({ register, preview }) => (preview ? null : <RegisterAsks register={register} />),
      registerBadge: ({ register, preview }) => (preview ? null : <RegisterOpenThreads register={register} />),
      unit: ({ unitId, preview }) => (preview ? null : <WorkingSign place={{ kind: "unit", scopeId: delegation.shownScopeId, unitId }} />),
      threadActions: ({ threadId, preview }) => (preview ? null : <AutoAssignStopped place={{ scopeId: scopeOfThread(delegation, threadId), threadId }} />),
      thread: ({ threadId, preview }) => (preview ? null : <ThreadWaiting threadId={threadId} />),
      sendActions: ({ threadId, preview }) => (preview ? null : <ThreadReviewBeside threadId={threadId} />),
      message: ({ threadId, messageId, preview }) => (preview ? null : <MessageNotes threadId={threadId} messageId={messageId} />),
      messageBody: ({ threadId, messageId, preview }) => {
        const scopeId = scopeOfThread(delegation, threadId);
        const thread = delegation.scopeStore(scopeId)?.threads.find(({ id }) => id === threadId);
        const message = thread?.messages.find(({ id }) => id === messageId);
        const ask = message == null ? null : messageAsks(message);
        return thread == null || message == null || ask == null ? null : <AskCard ask={ask} place={{ scopeId, threadId }} register={thread.register} text={message.text} preview={preview} />;
      },
      threadWaits,
      threadUnfinished: (threadId) => unanswered.has(threadId),
      // A preview names the agents of the state it shows, which may come from another import.
      agentLabel: (agentId) => labelInHistory(agents, agentId),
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
