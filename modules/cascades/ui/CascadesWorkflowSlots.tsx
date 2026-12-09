"use client";

import { Alert, AlertTitle, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useMemo, useState } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import InModule from "components/InModule";
import { attempt } from "components/notices";
import { howLongAgo } from "lib/elapsed";
import { requestPlace } from "lib/placeRequests";
import { threadPlace } from "workflow";
import { THREAD_BUTTON, ThreadView, useWorkflowSlots, useWorkflowView, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import type { ThreadPlace } from "../record";
import type { NoteView, ParkRequestView, ReachedThread } from "../view";
import { type CascadesPageValue, useCascade, useCascades } from "./context";
import { GoingThroughPanel, goingThroughContext, type GoingThroughValue, useGoingThrough } from "./GoingThrough";
import { signProposed } from "./signing";

/** What a parked thread says in place of a box for messages. */
const PARKED = "The thread is parked: it takes nothing but a request to unpark it.";

/** Open a thread, with the focus on one of its messages when `messageId` names one. */
function openThread(cascades: CascadesPageValue, place: { scopeId: string; threadId: string; messageId?: string | null }): void {
  const thread = cascades.scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
  if (thread == null) return;
  const index = place.messageId == null ? thread.messages.length - 1 : thread.messages.findIndex(({ id }) => id === place.messageId);
  requestPlace({ scopeId: place.scopeId, register: thread.register, unitId: threadPlace(thread) }, { leavePreview: true, message: { threadId: thread.id, index } });
}

/** "1 finding", "35 findings". */
const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The prompt to park threads in one step, naming each, those that cannot be parked with why; parking them calls `parked`, such as to go on with what they stood in the way of. */
export interface ParkAsk {
  threads: readonly ReachedThread[];
  /** Why they are to be parked, in one line. */
  why: string;
  parked?: () => Promise<void>;
}

/** The one prompt that parks threads: it names every thread to park and parks them all in one step once the spec owner approves; a thread whose cascade holds only signed changes cannot be parked, and is named with what it waits for. */
function ParkPrompt({ ask, onClose }: { ask: ParkAsk; onClose: () => void }) {
  const { client } = useCascades();
  const parkable = ask.threads.filter((thread) => thread.parkable);
  const signed = ask.threads.filter((thread) => !thread.parkable);
  const park = () => {
    onClose();
    attempt(async () => {
      await client.parkThreads(parkable.map(({ scopeId, threadId }) => ({ scopeId, threadId })));
      await ask.parked?.();
    }, "The threads could not be parked.");
  };
  return (
    <Dialog open onClose={onClose} aria-labelledby="park-prompt-title">
      <DialogTitle id="park-prompt-title">{parkable.length === 0 ? "These threads cannot be parked" : `Park ${parkable.length === 1 ? "this thread" : `these ${parkable.length} threads`}?`}</DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          <Typography variant="body2">{ask.why}</Typography>
          {parkable.map((thread) => (
            <Typography key={`${thread.scopeId} ${thread.threadId}`} variant="body2">
              · {thread.label}
            </Typography>
          ))}
          {parkable.length > 0 && (
            <Typography variant="caption" color="text.secondary">
              Their unsigned changes go out of the spec and stay with each thread until it is unparked. Signed changes stay.
            </Typography>
          )}
          {signed.length > 0 && (
            <Alert severity="info" variant="outlined">
              Hold only signed changes, so they stay in the way until you sign what they hold and resolve them: {signed.map(({ label }) => label).join(", ")}.
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{parkable.length === 0 ? "Close" : "Cancel"}</Button>
        {parkable.length > 0 && (
          <Button variant="contained" autoFocus onClick={park}>
            Park {parkable.length === 1 ? "it" : "them"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** The prompt to park threads the page shows, if any, and the way to show one. */
interface ParkPromptValue {
  ask: (ask: ParkAsk) => void;
}

/** Beside a unit's actions, on a unit a cascade holds: that thread, opened over the page at the chip, with a way to go to where it is. */
const UnitHeld = observer(function UnitHeld({ unitId }: { unitId: string }) {
  const cascades = useCascades();
  const { preview } = useWorkflowView();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const holder = cascades.view.holds[unitId];
  if (holder == null) return null;
  const store = cascades.scopeStore(holder.scopeId);
  const thread = store?.threads.find(({ id }) => id === holder.threadId) ?? null;
  return (
    <>
      <Chip
        size="small"
        variant="outlined"
        label={`Held by “${holder.label}”`}
        aria-label={`Held by the cascade of “${holder.label}”. Open the thread`}
        {...{ [THREAD_BUTTON]: true }}
        onClick={(event) => setAnchor(anchor == null ? event.currentTarget : null)}
      />
      {anchor != null && store != null && thread != null && (
        <InModule store={store} scopeId={holder.scopeId} onLeave={() => setAnchor(null)}>
          <ThreadView
            register={thread.register}
            place={threadPlace(thread)}
            form="overlay"
            anchor={anchor}
            editable={preview == null}
            autoFocus
            focusMessage={null}
            onMessageFocused={() => {}}
            onShow={() => {}}
            title={holder.label}
            onGoTo={() => {
              setAnchor(null);
              openThread(cascades, holder);
            }}
            onClose={() => setAnchor(null)}
          />
        </InModule>
      )}
    </>
  );
});

/** What a note says: a finding's how and rule, the choice a unit makes, or a pointer's text. */
function NoteText({ note }: { note: NoteView }) {
  switch (note.body.kind) {
    case "choice":
      return <Typography variant="body2">{note.body.choice}</Typography>;
    case "pointer":
      return <Typography variant="body2">{note.body.text}</Typography>;
    case "finding":
      return (
        <>
          <Typography variant="body2">{note.body.how}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
            Rule: {note.body.rule}
          </Typography>
        </>
      );
  }
}

/**
 * Under a unit's content: each finding and choice open in a thread on it,
 * with the agent that gave it, when, whether it is on that agent's own work,
 * marked for rechecking once the unit changed since; with a way to open the
 * reply that gave it, and to dismiss it.
 */
const UnitNotes = observer(function UnitNotes({ unitId, locked }: { unitId: string; locked: boolean }) {
  const cascades = useCascades();
  const agents = useAgents().view.agents;
  const notes = cascades.view.cascades.flatMap(({ notes: open }) => open.filter((note) => note.body.kind !== "pointer" && note.body.unitId === unitId));
  return (
    <>
      {notes.map((note) => (
        <Alert
          key={note.id}
          severity={note.body.kind === "finding" ? "warning" : "info"}
          variant="outlined"
          sx={{ mt: 1 }}
          action={
            <Stack direction="row" sx={{ gap: 0.5 }}>
              <Button size="small" color="inherit" onClick={() => openThread(cascades, note)}>
                Open the reply
              </Button>
              {!locked && (
                <Button size="small" color="inherit" onClick={() => attempt(() => cascades.client.dismissNote(note.scopeId, note.threadId, note.id), "It could not be dismissed.")}>
                  Dismiss
                </Button>
              )}
            </Stack>
          }
        >
          <AlertTitle>
            {note.body.kind === "finding" ? "Finding by" : "Yours to decide, named by"} “{labelOfId(agents, note.agentId)}”
            {note.ownWork ? ", on its own work" : ""} · {howLongAgo(note.at)}
            {note.recheck ? " · changed since: recheck" : ""}
          </AlertTitle>
          <NoteText note={note} />
        </Alert>
      ))}
    </>
  );
});

/** An agent's request, made in its thread, to park threads: the threads, and the spec owner's way to approve it, parking them all in one step, or decline it; once decided, how and when. */
function ParkRequestNote({ place, request, locked }: { place: ThreadPlace; request: ParkRequestView; locked: boolean }) {
  const { client } = useCascades();
  const agents = useAgents().view.agents;
  const decide = (how: "approved" | "declined") => attempt(() => client.decideParkRequest(place.scopeId, place.threadId, request.id, how), "The request could not be decided.");
  return (
    <Alert
      severity={request.decided == null ? "warning" : "info"}
      variant="outlined"
      action={
        request.decided == null &&
        !locked && (
          <Stack direction="row" sx={{ gap: 0.5 }}>
            <Button size="small" color="inherit" onClick={() => decide("declined")}>
              Decline
            </Button>
            <Button size="small" color="inherit" variant="outlined" onClick={() => decide("approved")}>
              Park {request.threads.length === 1 ? "it" : "them"}
            </Button>
          </Stack>
        )
      }
    >
      <AlertTitle>
        “{labelOfId(agents, request.agentId)}” asks to park {request.threads.length === 1 ? "a thread" : `${request.threads.length} threads`} · {howLongAgo(request.at)}
        {request.decided == null ? "" : ` · ${request.decided.how === "approved" ? "you parked" : "you declined"} ${howLongAgo(request.decided.at)}`}
      </AlertTitle>
      {request.threads.map((thread) => (
        <Typography key={`${thread.scopeId} ${thread.threadId}`} variant="body2">
          · {thread.label}
        </Typography>
      ))}
    </Alert>
  );
}

/**
 * Under an open thread's state: what its cascade holds; a way to go through
 * it while it is not parked and holds a unit, has an open finding, choice or
 * pointer, or proposes a unit; while the offer stands, a way to sign the
 * proposed units in one act; a way to park it while it has unsigned changes;
 * while it is parked, that it is, and the one way to unpark it; and each
 * request to park made in it, open to the spec owner's decision until they
 * decide it. While a cascade is gone through, none of these changes
 * anything, so none is offered.
 */
const CascadeSummary = observer(function CascadeSummary({ threadId, parkPrompt, locked }: { threadId: string; parkPrompt: ParkPromptValue; locked: boolean }) {
  const cascades = useCascades();
  const { scopeStore } = cascades;
  const goingThrough = useGoingThrough();
  const scopeId = cascades.scopes.find(({ id }) => scopeStore(id)?.threads.some((thread) => thread.id === threadId))?.id ?? null;
  const place = scopeId == null ? null : { scopeId, threadId };
  const cascade = useCascade(place);
  if (place == null || cascade == null) return null;
  const store = scopeStore(place.scopeId);
  const count = (kind: NoteView["body"]["kind"]) => cascade.notes.filter(({ body }) => body.kind === kind).length;
  const parts = [
    ...(cascade.changed.length === 0 ? [] : [`${counted(cascade.changed.length, "item", "items")} changed`]),
    ...(count("finding") === 0 ? [] : [counted(count("finding"), "open finding", "open findings")]),
    ...(count("choice") === 0 ? [] : [counted(count("choice"), "choice", "choices")]),
    ...(count("pointer") === 0 ? [] : [counted(count("pointer"), "pointer", "pointers")]),
    ...(cascade.proposed.length === 0 ? [] : [`${counted(cascade.proposed.length, "unit", "units")} proposed`]),
  ];
  const label = store?.threads.find(({ id }) => id === threadId) == null ? "" : `the thread on ${store!.registerLabel(cascade.register)}`;
  const holdsAny = Object.values(cascades.view.holds).some((holder) => holder.scopeId === place.scopeId && holder.threadId === place.threadId);
  const goesThrough = cascade.parked == null && (holdsAny || cascade.notes.length > 0 || cascade.proposed.length > 0);
  /** Unpark the thread; while that would reach into what other threads hold, ask to park them, then try again. */
  const unpark = async (): Promise<void> => {
    const reached = await cascades.client.unparkThread(place.scopeId, place.threadId);
    if (reached.length === 0) return;
    parkPrompt.ask({
      threads: reached,
      why: `Unparking ${label} would change, put out of date or build on what these threads hold. Park them, and it unparks.`,
      parked: unpark,
    });
  };
  return (
    <Stack spacing={0.5}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        {parts.length > 0 && <Typography variant="body2">{parts.join(" · ")}</Typography>}
        {cascade.parked != null && <Typography variant="body2">Parked: {counted(cascade.parked.changes, "change", "changes")} set aside</Typography>}
        {goesThrough && !locked && (
          <Button size="small" variant="outlined" onClick={() => goingThrough.start(place)}>
            Go through
          </Button>
        )}
        {cascade.offered && store != null && !locked && (
          <Button size="small" variant="contained" onClick={() => signProposed(store, cascade)}>
            Sign these {cascade.proposed.filter(({ signable }) => signable).length}
          </Button>
        )}
        {cascade.parkable && !locked && (
          <Button size="small" onClick={() => parkPrompt.ask({ threads: [{ ...place, label: label === "" ? "This thread" : label, parkable: true }], why: "Parking sets its unsigned changes aside, so other work can go ahead." })}>
            Park
          </Button>
        )}
        {cascade.parked != null &&
          !locked &&
          (cascade.parked.unparksDirectly ? (
            <Button size="small" variant="outlined" onClick={() => attempt(unpark, "The thread could not be unparked.")}>
              Unpark
            </Button>
          ) : (
            cascades.askToUnpark?.(place)
          ))}
      </Stack>
      {cascade.parkRequests.map((request) => (
        <ParkRequestNote key={request.id} place={place} request={request} locked={locked} />
      ))}
    </Stack>
  );
});

/** Under a thread message that is a Review answer, that it is. */
const MessageNote = observer(function MessageNote({ threadId, messageId }: { threadId: string; messageId: string }) {
  const { view } = useCascades();
  if (!view.cascades.some((cascade) => cascade.threadId === threadId && cascade.reviewAnswers.includes(messageId))) return null;
  return (
    <Typography variant="caption" color="text.secondary">
      Review answer
    </Typography>
  );
});

/** The lock of the page while the spec owner goes through a cascade: it offers no signature, and messages only in the cascade's thread; none while nothing is gone through. */
function lockFor(place: ThreadPlace | null): WorkflowSlots["lock"] {
  if (place == null) return null;
  return { signable: () => false, allows: (threadId) => threadId === place.threadId };
}

/**
 * Cascades' parts of the workflow's unit, thread and message views, after
 * those the slots already hold: the thread holding a unit, the findings and
 * choices open on it, a thread's cascade with the ways to go through it,
 * sign what it proposes, park and unpark it, the Review answers, and the
 * lock while a cascade is gone through. A parked thread takes no message.
 * Nothing shows in a preview of an earlier state.
 */
export default function CascadesWorkflowSlots({ children }: { children: ReactNode }) {
  const cascades = useCascades();
  const outer = useWorkflowSlots();
  const [goingThroughPlace, setGoingThroughPlace] = useState<ThreadPlace | null>(null);
  const [parking, setParking] = useState<ParkAsk | null>(null);
  const goingThrough = useMemo<GoingThroughValue>(() => ({ place: goingThroughPlace, start: setGoingThroughPlace, end: () => setGoingThroughPlace(null) }), [goingThroughPlace]);
  const parkPrompt = useMemo<ParkPromptValue>(() => ({ ask: setParking }), []);
  const slots = useMemo<WorkflowSlots>(() => {
    const parked = new Set(cascades.view.cascades.flatMap(({ threadId, parked: set }) => (set == null ? [] : [threadId])));
    return {
      ...outer,
      unit: (props) => (
        <>
          {outer.unit?.(props)}
          {!props.preview && <UnitHeld unitId={props.unitId} />}
        </>
      ),
      unitNotes: (props) => (
        <>
          {outer.unitNotes?.(props)}
          {!props.preview && <UnitNotes unitId={props.unitId} locked={goingThroughPlace != null} />}
        </>
      ),
      thread: (props) => (
        <>
          {outer.thread?.(props)}
          {!props.preview && <CascadeSummary threadId={props.threadId} parkPrompt={parkPrompt} locked={goingThroughPlace != null} />}
        </>
      ),
      message: (props) => (
        <>
          {outer.message?.(props)}
          {!props.preview && <MessageNote threadId={props.threadId} messageId={props.messageId} />}
        </>
      ),
      // While the spec owner goes through a cascade, the page offers nothing but messages in its thread.
      lock: lockFor(goingThroughPlace),
      threadClosed: (threadId) => (parked.has(threadId) ? PARKED : (outer.threadClosed?.(threadId) ?? null)),
    };
  }, [cascades, outer, goingThroughPlace, parkPrompt]);
  return (
    <goingThroughContext.Provider value={goingThrough}>
      <workflowSlotsContext.Provider value={slots}>
        {children}
        {goingThroughPlace != null && <GoingThroughPanel place={goingThroughPlace} />}
        {parking != null && <ParkPrompt ask={parking} onClose={() => setParking(null)} />}
      </workflowSlotsContext.Provider>
    </goingThroughContext.Provider>
  );
}
