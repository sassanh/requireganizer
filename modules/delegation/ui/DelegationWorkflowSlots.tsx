"use client";

import { Alert, AlertTitle, Button, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useMemo, useState } from "react";

import { labelOfId, labelOfName } from "agents";
import { ContextDialog, NameField, useAgents } from "agents/ui";
import { attempt, notify } from "components/notices";
import { howLongAgo } from "lib/elapsed";
import { requestPlace } from "lib/placeRequests";
import type { Store } from "store";
import { capitalized } from "utilities";
import { authorLabel, parseUnitId, REMOVED_ITEM, threadPlace, type ThreadMessage, type UnsignedReason } from "workflow";
import { type ThreadSendProps, type UnitFilter, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import { replyAgent } from "../annotations";
import type { NoteView, ProposalView, ReplyPlace } from "../host";
import { threadKey } from "../record";
import { choicesFor } from "./choices";
import { type DelegationPageValue, useDelegation } from "./context";
import ReplyChangesDialog from "./ReplyChangesDialog";
import SendChoice, { openSendChoice } from "./SendChoice";
import { WaitControls } from "./ThreadList";
import WorkingSign from "./WorkingSign";

/** Why a unit of a set was left unsigned, as the spec owner reads it. */
const UNSIGNED_REASONS: Record<UnsignedReason, string> = { changed: "changed since the proposal", "not-signable": "not signable", "not-in-set": "not signed in sets in its register" };

/** Who gave a note or a proposal, as the spec owner reads it now. */
function useReplyAgent(): (place: ReplyPlace) => string {
  const agents = useAgents().view.agents;
  return (place) => (place.agentId == null ? null : labelOfId(agents, place.agentId)) ?? labelOfName(agents, place.writtenBy);
}

/**
 * Under a register's header: the agent work sign and the ways to ask for the
 * register to be updated or reviewed and, from a complete register, for every
 * stage building on it that may be asked to be updated, in one step. Each
 * ask opens a thread of its own on the register it asks for.
 */
const RegisterAsks = observer(function RegisterAsks({ register }: { register: string }) {
  const { client, view, shownScopeId, scopeStore } = useDelegation();
  const agents = useAgents().view;
  const store = scopeStore(shownScopeId);
  if (store == null) return null;
  const asks = view.asks.find((entry) => entry.moduleId === shownScopeId && entry.register === register);
  const choices = (asked: string) => choicesFor(agents, view, store, { moduleId: shownScopeId, register: asked, threadId: null });
  const parts: ReactNode[] = [
    ...(asks?.update === true
      ? [<SendChoice key="update" label="Ask to update" variant="outlined" choices={choices(register)} onSend={(to) => attempt(() => client.askToUpdate(shownScopeId, [register], to), "The update could not be asked for.")} />]
      : []),
    ...(asks?.review === true
      ? [<SendChoice key="review" label="Ask to review" variant="outlined" choices={choices(register)} onSend={(to) => attempt(() => client.askToReview(shownScopeId, register, to), "The review could not be asked for.")} />]
      : []),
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
      <WorkingSign place={{ kind: "register", moduleId: shownScopeId, register }} />
      {parts}
    </Stack>
  );
});

/** Beside a unit's actions: the agent work sign. */
function UnitWorking({ unitId }: { unitId: string }) {
  const { shownScopeId } = useDelegation();
  return <WorkingSign place={{ kind: "unit", moduleId: shownScopeId, unitId }} />;
}

/** Open the reply that gave a note or a proposal, in its thread, with the focus on it. */
function openReply(delegation: DelegationPageValue, place: ReplyPlace): void {
  const thread = delegation.scopeStore(place.moduleId)?.threads.find(({ id }) => id === place.threadId);
  if (thread == null) return;
  const index = thread.messages.findIndex(({ id }) => id === place.messageId);
  requestPlace({ moduleId: place.moduleId, register: thread.register, unitId: threadPlace(thread) }, { leavePreview: true, message: { threadId: thread.id, index } });
}

/**
 * Under a unit's content: each finding and choice agents' replies give on
 * it, while the unit is as it was when the note was given, with the agent
 * that gave it, when, whether it is on that agent's own work, and a way to
 * open the reply that gave it.
 */
const UnitNotes = observer(function UnitNotes({ unitId }: { unitId: string }) {
  const delegation = useDelegation();
  const agentOf = useReplyAgent();
  const notes = delegation.view.notes.filter((note) => note.unitId === unitId && !note.changed);
  return (
    <>
      {notes.map((note) => (
        <Alert
          key={`${note.messageId} ${note.note.kind === "finding" ? note.note.rule : "choice"}`}
          severity={note.note.kind === "finding" ? "warning" : "info"}
          variant="outlined"
          sx={{ mt: 1 }}
          action={
            <Button size="small" color="inherit" onClick={() => openReply(delegation, note)}>
              Open the reply
            </Button>
          }
        >
          <AlertTitle>
            {note.note.kind === "finding" ? "Finding by" : "Yours to decide, named by"} {agentOf(note)}
            {note.ownWork ? ", on its own work" : ""}
            {note.at == null ? "" : ` · ${howLongAgo(note.at)}`}
          </AlertTitle>
          <NoteText note={note} />
        </Alert>
      ))}
    </>
  );
});

/** What a note says: a finding's how and rule, or the choice a unit makes. */
function NoteText({ note }: { note: NoteView }) {
  if (note.note.kind === "choice") return <Typography variant="body2">{note.note.choice}</Typography>;
  return (
    <>
      <Typography variant="body2">{note.note.how}</Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
        Rule: {note.note.rule}
      </Typography>
    </>
  );
}

/** One unit a reply's summary leads to, with what the spec owner is told of it there. */
interface WalkedUnit {
  unitId: string;
  /** It changed since the reply, or can no longer be signed as proposed. */
  changed: boolean;
  ownWork: boolean;
}

/**
 * One line of a reply's summary: how many units its findings, its choices
 * or its proposal name, and a way to go to them one by one, telling for the
 * unit gone to whether it changed since and whether it is on the agent's
 * own work. The details are on each unit, where it is gone to.
 */
const UnitWalk = observer(function UnitWalk({ moduleId, label, color, units, changedLabel, children }: { moduleId: string; label: string; color: string; units: readonly WalkedUnit[]; changedLabel: string; children?: ReactNode }) {
  const { scopeStore } = useDelegation();
  const [index, setIndex] = useState<number | null>(null);
  const store = scopeStore(moduleId);
  const shown = index == null ? null : units[index];
  const go = (next: number) => {
    const unit = units[next];
    const register = unit == null ? undefined : store?.unitState(unit.unitId)?.register;
    if (unit == null || register == null) return;
    setIndex(next);
    requestPlace({ moduleId, register, unitId: unit.unitId }, { leavePreview: true });
  };
  return (
    <Stack spacing={0.25} sx={{ pl: 1, borderLeft: 2, borderColor: color, alignItems: "flex-start" }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="body2">{label}</Typography>
        {units.length > 0 && (
          <Button size="small" onClick={() => go(index == null ? 0 : (index + 1) % units.length)}>
            {index == null ? "Go through them" : "Next"}
          </Button>
        )}
        {children}
      </Stack>
      {shown != null && (
        <Typography variant="caption" color="text.secondary">
          {store?.unitLabel(shown.unitId) ?? capitalized(REMOVED_ITEM)} ({index! + 1} of {units.length})
          {shown.changed ? ` · ${changedLabel}` : ""}
          {shown.ownWork ? " · on its own work" : ""}
        </Typography>
      )}
    </Stack>
  );
});

/** What the spec owner asks, in the thread, when they ask for a reply's findings to be fixed. */
const FIX_FINDINGS = "Fix the units the findings of your reply above name, as each finding says, and answer with what you changed.";

/** "1 finding", "35 findings". */
const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Under a reply: how many units its findings, its choices and its proposal
 * name, each with a way to go to them one by one; while its thread is open,
 * a way to ask an agent in it to fix what the findings name; and while the
 * proposal's offer stands, a way to sign in one act the units still as
 * proposed.
 */
const ReplySummary = observer(function ReplySummary({ moduleId, threadId, notes, proposal }: { moduleId: string; threadId: string; notes: readonly NoteView[]; proposal: ProposalView | undefined }) {
  const delegation = useDelegation();
  const { scopeStore } = delegation;
  const agents = useAgents().view;
  const agentOf = useReplyAgent();
  const findings = notes.filter((note) => note.note.kind === "finding");
  const choices = notes.filter((note) => note.note.kind === "choice");
  const walked = (each: readonly NoteView[]) => each.map(({ unitId, changed, ownWork }) => ({ unitId, changed, ownWork }));
  const store = scopeStore(moduleId);
  const thread = store?.threads.find(({ id }) => id === threadId);
  const signSet = (shown: ProposalView) =>
    attempt(async () => {
      if (store == null) return;
      const outcome = await store.signSet({
        basis: { proposal: shown.messageId, agent: agentOf(shown) },
        units: shown.units.map(({ unitId, covers }) => ({ unitId, covers })),
      });
      const unsigned = outcome.unsigned.map(({ unitId, reason }) => `${store.unitLabel(unitId)} (${UNSIGNED_REASONS[reason]})`);
      notify(`Signed ${outcome.signed.length} of ${shown.units.length}.${unsigned.length === 0 ? "" : ` Left unsigned: ${unsigned.join(", ")}.`}`);
    }, "The set could not be signed.");
  return (
    <>
      {findings.length > 0 && (
        <UnitWalk
          moduleId={moduleId}
          label={`${counted(new Set(findings.map(({ note }) => JSON.stringify(note))).size, "finding", "findings")} on ${counted(new Set(findings.map(({ unitId }) => unitId)).size, "unit", "units")}`}
          color="warning.main"
          units={walked(findings)}
          changedLabel="changed since"
        >
          {thread != null && thread.resolution == null && store != null && (
            <SendChoice
              label="Ask to fix these"
              variant="outlined"
              choices={choicesFor(agents, delegation.view, store, { moduleId, register: thread.register, threadId })}
              onSend={(to) => attempt(async () => delegation.withAssignment(to, () => store.replyAsSpecOwner(threadId, FIX_FINDINGS)), "The ask to fix could not be sent.")}
            />
          )}
        </UnitWalk>
      )}
      {choices.length > 0 && <UnitWalk moduleId={moduleId} label={`${counted(choices.length, "choice", "choices")} yours to decide`} color="info.main" units={walked(choices)} changedLabel="changed since" />}
      {proposal != null && (
        <UnitWalk
          moduleId={moduleId}
          label={`${counted(proposal.units.length, "unit", "units")} proposed for signing in one act`}
          color="success.main"
          units={proposal.units.map(({ unitId, signable, ownWork }) => ({ unitId, changed: !signable, ownWork }))}
          changedLabel="no longer signable as proposed"
        >
          {proposal.offered && (
            <Button size="small" variant="contained" onClick={() => signSet(proposal)}>
              Sign these {proposal.units.filter((unit) => unit.signable).length}
            </Button>
          )}
        </UnitWalk>
      )}
    </>
  );
});

/**
 * Under an open thread's state: while it waits for an agent, since when,
 * which agent has it and since when, or that no agent has it, with the ways
 * to act on it; a way to see the context of each internal agent that had
 * it; and a way to name the internal agent started in it while it has no
 * name.
 */
const ThreadWaiting = observer(function ThreadWaiting({ threadId }: { threadId: string }) {
  const { view, shownScopeId } = useDelegation();
  const agents = useAgents().view.agents;
  const [context, setContext] = useState<string | null>(null);
  const waiting = view.waiting.find(({ moduleId, thread }) => moduleId === shownScopeId && thread.id === threadId);
  const key = threadKey({ moduleId: shownScopeId, threadId });
  const internal = [...new Set(view.threadAgents[key] ?? [])].flatMap((agentId) => agents.filter((agent) => agent.id === agentId && agent.kind === "internal"));
  const unnamed = agents.find((agent) => agent.kind === "internal" && agent.name == null && !agent.archived && view.startedIn[agent.id]?.moduleId === shownScopeId && view.startedIn[agent.id]?.threadId === threadId);
  if (waiting == null && internal.length === 0) return null;
  return (
    <Stack spacing={0.5}>
      {waiting != null && <WaitControls waiting={waiting} />}
      {internal.length > 0 && (
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap" }}>
          {internal.map((agent) => (
            <Button key={agent.id} size="small" onClick={() => setContext(agent.id)}>
              Context of {labelOfId(agents, agent.id)}
            </Button>
          ))}
        </Stack>
      )}
      {unnamed != null && <NameField agent={unnamed} />}
      {context != null && <ContextDialog agentId={context} topic={key} onClose={() => setContext(null)} />}
    </Stack>
  );
});

/**
 * Under a thread message: how many units its findings, choices and
 * proposal name, each with a way to go to them; under an agent's reply sent with changes, a way to
 * see the item changes it made; and under a message of the spec owner's
 * that set the thread waiting, that it was withdrawn from waiting and when.
 */
const MessageNotes = observer(function MessageNotes({ threadId, messageId }: { threadId: string; messageId: string }) {
  const { view, shownScopeId, scopeStore } = useDelegation();
  const [showingChanges, setShowingChanges] = useState(false);
  const store = scopeStore(shownScopeId);
  const message = store?.threads.find(({ id }) => id === threadId)?.messages.find(({ id }) => id === messageId);
  const notes = view.notes.filter((note) => note.moduleId === shownScopeId && note.messageId === messageId);
  const proposal = view.proposals.find((each) => each.moduleId === shownScopeId && each.messageId === messageId);
  const withdrawn = view.withdrawn.find((note) => note.moduleId === shownScopeId && note.threadId === threadId && note.messageId === messageId);
  const changes = message?.author.kind === "agent" && message.withChanges === true;
  if (notes.length === 0 && proposal == null && withdrawn == null && !changes) return null;
  return (
    <Stack spacing={0.75} sx={{ mt: 0.5, alignItems: "flex-start" }}>
      <ReplySummary moduleId={shownScopeId} threadId={threadId} notes={notes} proposal={proposal} />
      {changes && (
        <Button size="small" onClick={() => setShowingChanges(true)}>
          Item changes
        </Button>
      )}
      {withdrawn != null && (
        <Typography variant="caption" color="text.secondary">
          Withdrawn from waiting for an agent {howLongAgo(withdrawn.at)}
        </Typography>
      )}
      {showingChanges && <ReplyChangesDialog messageId={messageId} onClose={() => setShowingChanges(false)} />}
    </Stack>
  );
});

/** Where a thread's send button sends, as its key names it. */
const sendPlace = ({ register, unitId, threadId }: Pick<ThreadSendProps, "register" | "unitId" | "threadId">) => `${register} ${unitId ?? ""} ${threadId ?? ""}`;

/** The thread's send button: it sends the message and assigns the thread to the agent chosen, or to none. */
const ThreadSend = observer(function ThreadSend({ label, disabled, ...props }: ThreadSendProps & { label: string; disabled: boolean }) {
  const delegation = useDelegation();
  const agents = useAgents().view;
  const store = delegation.scopeStore(delegation.shownScopeId);
  if (store == null) return null;
  return (
    <SendChoice
      label={label}
      place={sendPlace(props)}
      disabled={disabled}
      choices={choicesFor(agents, delegation.view, store, { moduleId: delegation.shownScopeId, register: props.register, threadId: props.threadId })}
      onSend={(to) => attempt(() => delegation.withAssignment(to, props.send), "The message could not be sent.")}
    />
  );
});

/**
 * The sets of a register's units its latest review offers to show alone: the
 * units its findings name, those its choices name, and those it proposes
 * that can still be signed as proposed; none for a set that names nothing.
 */
function reviewFilters(delegation: DelegationPageValue, labelOf: (agentId: string) => string, register: string): UnitFilter[] {
  const { view, shownScopeId } = delegation;
  const replies = [...view.notes.map(({ messageId, at, agentId, writtenBy, moduleId }) => ({ messageId, at, agentId, writtenBy, moduleId })), ...view.proposals]
    .filter(({ moduleId }) => moduleId === shownScopeId)
    .filter(({ messageId }) => delegation.scopeStore(shownScopeId)?.threads.some((thread) => thread.register === register && thread.unitId == null && thread.messages.some(({ id }) => id === messageId)) === true);
  const latest = replies.sort((left, right) => (left.at ?? "").localeCompare(right.at ?? "")).at(-1);
  if (latest == null) return [];
  const by = latest.agentId == null ? latest.writtenBy : labelOf(latest.agentId);
  const notes = view.notes.filter(({ messageId }) => messageId === latest.messageId);
  const proposal = view.proposals.find(({ messageId }) => messageId === latest.messageId);
  const sets: UnitFilter[] = [
    { id: `${latest.messageId}:findings`, label: `Findings by ${by}`, unitIds: new Set(notes.filter(({ note }) => note.kind === "finding").map(({ unitId }) => unitId)) },
    { id: `${latest.messageId}:choices`, label: "Yours to decide", unitIds: new Set(notes.filter(({ note }) => note.kind === "choice").map(({ unitId }) => unitId)) },
    { id: `${latest.messageId}:proposal`, label: `Proposed by ${by}`, unitIds: new Set((proposal?.units ?? []).filter(({ signable }) => signable).map(({ unitId }) => unitId)) },
  ];
  return sets.filter(({ unitIds }) => unitIds.size > 0);
}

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
    const labelOf = (agentId: string) => labelOfId(agents, agentId) ?? "An agent";
    // Whom each open thread waits for: the agent that has it; else the spec owner, whatever its last message.
    const threadWaits = new Map<string, { forSpecOwner: boolean; who: string }>();
    for (const { id } of delegation.scopes) {
      for (const thread of delegation.scopeStore(id)?.threads ?? []) {
        if (thread.resolution == null && thread.messages.at(-1)?.author.kind === "person") threadWaits.set(thread.id, { forSpecOwner: true, who: "Waits for you" });
      }
    }
    for (const { thread, holder } of delegation.view.waiting) {
      threadWaits.set(thread.id, holder == null ? { forSpecOwner: true, who: "Waits for you to assign it" } : { forSpecOwner: false, who: `${labelOf(holder.agentId)} has it` });
    }
    return {
      register: ({ register, preview }) => (preview ? null : <RegisterAsks register={register} />),
      unit: ({ unitId, preview }) => (preview ? null : <UnitWorking unitId={unitId} />),
      unitNotes: ({ unitId, preview }) => (preview ? null : <UnitNotes unitId={unitId} />),
      thread: ({ threadId, preview }) => (preview ? null : <ThreadWaiting threadId={threadId} />),
      message: ({ threadId, messageId, preview }) => (preview ? null : <MessageNotes threadId={threadId} messageId={messageId} />),
      threadWaits,
      unitFilters: ({ register }) => reviewFilters(delegation, labelOf, register),
      messageAuthor: (message: ThreadMessage) => {
        if (message.author.kind !== "agent") return authorLabel(message.author);
        const agentId = replyAgent(message);
        return (agentId == null ? null : labelOfId(agents, agentId)) ?? labelOfName(agents, message.author.name);
      },
      send: {
        render: (props) => <ThreadSend {...props} />,
        // The send key opens the choice of whom to send to, as the button does: the system never picks an agent.
        submit: async (props) => {
          openSendChoice(sendPlace(props));
        },
      },
    };
  }, [delegation, agents]);
  return <workflowSlotsContext.Provider value={slots}>{children}</workflowSlotsContext.Provider>;
}
