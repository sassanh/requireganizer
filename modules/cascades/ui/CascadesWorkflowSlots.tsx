"use client";

import { FactCheck, PauseCircleOutlined, PlaylistPlay } from "@mui/icons-material";
import { Alert, Box, Button, ButtonBase, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, ListItemIcon, ListItemText, MenuItem, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { ActionTooltip, ShortcutLabel } from "actions/ActionHint";
import { goThroughShortcut, parkShortcut } from "actions/actions";
import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import InModule from "components/InModule";
import { attempt } from "components/notices";
import { matchesShortcut } from "hooks/shortcuts";
import { howLongAgo } from "lib/elapsed";
import { requestPlace, shownFocus } from "lib/placeRequests";
import type { Store } from "store";
import { inListOrder, type Thread, threadPlace } from "workflow";
import { canWriteInThread, THREAD_BUTTON, ThreadRow, ThreadView, useLeave, useWorkflowSlots, useWorkflowView, type WorkflowSlots, workflowSlotsContext, writeInThread, WrittenText } from "workflow/ui";

import { frozenText, heldUnitText } from "../cascade";
import type { ThreadPlace } from "../record";
import { type CascadesView, type CascadeView, type FrontView, type NamedThread, type NoteView, type ParkRequestView, type ReachedThread, registerKey } from "../view";
import { AgentNote, CascadeNote } from "./AgentNote";
import { type CascadesPageValue, useCascade, useCascades } from "./context";
import { addressRequest, frontLabel, frontSummary, openFront, threadFront, writeRequest } from "./front";
import { GoingThroughPanel, goingThroughContext, type GoingThroughValue, type Group, pointerGroupId, type RegisterPlace, sameGroup, scopesHolding, SIGNABLE_GROUP, signableHeld, useCascadeGroups, useGoingThrough } from "./GoingThrough";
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

/** The one prompt that parks threads: it names every thread to park and parks them all in one step once the spec owner approves; a thread that cannot be parked now is named apart. */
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
              Their unsigned changes go out of the spec and stay with each thread until it is unparked, and their cascades stop holding. Signed changes stay.
            </Typography>
          )}
          {signed.length > 0 && (
            <Alert severity="info" variant="outlined">
              Cannot be parked now, so they stay in the way until you sign what they hold and resolve them: {signed.map(({ label }) => label).join(", ")}.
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
        <InModule store={store} scopeId={holder.scopeId}>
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
            onGoTo={() => openThread(cascades, holder)}
            onClose={() => setAnchor(null)}
          />
        </InModule>
      )}
    </>
  );
});

/**
 * After a register's own open threads: each open thread of another place,
 * of any module or the product level, whose cascade's Hold has a unit in the
 * register, as the row a thread of the register shows as, opening the same
 * thread. It shows only while its Hold has a unit here, so not once that is
 * signed, the thread is resolved or its cascade is parked. The row opens the
 * thread right here, over the page, as a unit it holds opens it, with a way
 * to go to where it is.
 */
const HeldThreads = observer(function HeldThreads({ register }: { register: string }) {
  const cascades = useCascades();
  const { module } = useWorkflowView();
  const own = new Set(module.threadsOfRegister(register).map(({ id }) => id));
  const shown = new Map<string, NamedThread>();
  for (const [unitId, holder] of Object.entries(cascades.view.holds)) {
    const key = `${holder.scopeId} ${holder.threadId}`;
    if (shown.has(key) || own.has(holder.threadId) || module.unitState(unitId)?.register !== register) continue;
    shown.set(key, holder);
  }
  const rows = [...shown.values()].flatMap((holder) => {
    const store = cascades.scopeStore(holder.scopeId);
    const thread = store?.threads.find(({ id }) => id === holder.threadId);
    return store == null || thread == null || thread.resolution != null ? [] : [{ ...holder, store, thread }];
  });
  return (
    <>
      {inListOrder(rows, ({ thread }) => thread).map((row) => (
        <HeldThreadRow key={`${row.scopeId} ${row.thread.id}`} holder={row} store={row.store} thread={row.thread} />
      ))}
    </>
  );
});

/** One row of `HeldThreads`: the thread's row, which opens the thread over the page at its chip. */
const HeldThreadRow = observer(function HeldThreadRow({ holder, store, thread }: { holder: NamedThread; store: Store; thread: Thread }) {
  const cascades = useCascades();
  const { preview } = useWorkflowView();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <InModule store={store} scopeId={holder.scopeId}>
      <ThreadRow
        register={thread.register}
        place={threadPlace(thread)}
        hereLabel={holder.label}
        onOpenHere={(chip) => setAnchor(anchor == null ? chip : null)}
      />
      {anchor != null && (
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
          onGoTo={() => openThread(cascades, holder)}
          onClose={() => setAnchor(null)}
        />
      )}
    </InModule>
  );
});

/**
 * Under a unit's content: each finding and choice open in a thread on it,
 * with the agent that gave it, when, whether it is on that agent's own work,
 * marked for rechecking once the unit changed since; with a way to open the
 * reply that gave it, and to dismiss it.
 */
const UnitNotes = observer(function UnitNotes({ unitId, locked }: { unitId: string; locked: boolean }) {
  const cascades = useCascades();
  const notes = cascades.view.cascades.flatMap(({ notes: open }) => open.filter((note) => note.body.kind !== "pointer" && note.body.unitId === unitId));
  return (
    <>
      {notes.map((note) => (
        <Box key={note.id} sx={{ mt: 1 }}>
          <CascadeNote
            note={note}
            actions={
              <>
                <Button size="small" color="inherit" onClick={() => openThread(cascades, note)}>
                  Open the reply
                </Button>
                {!locked && (
                  <Button size="small" color="inherit" onClick={() => attempt(() => cascades.client.dismissNote(note.scopeId, note.threadId, note.id), "It could not be dismissed.")}>
                    Dismiss
                  </Button>
                )}
              </>
            }
          />
        </Box>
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
    <AgentNote
      severity={request.decided == null ? "warning" : "info"}
      title={`“${labelOfId(agents, request.agentId)}” asks to park ${request.threads.length === 1 ? "a thread" : `${request.threads.length} threads`}`}
      when={`${howLongAgo(request.at)}${request.decided == null ? "" : ` · ${request.decided.how === "approved" ? "you parked" : "you declined"} ${howLongAgo(request.decided.at)}`}`}
      actions={
        request.decided == null &&
        !locked && (
          <>
            <Button size="small" color="inherit" onClick={() => decide("declined")}>
              Decline
            </Button>
            <Button size="small" color="inherit" variant="outlined" onClick={() => decide("approved")}>
              Park {request.threads.length === 1 ? "it" : "them"}
            </Button>
          </>
        )
      }
    >
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {request.threads.map((thread) => (
          <Typography key={`${thread.scopeId} ${thread.threadId}`} component="li" variant="body2">
            {thread.label}
          </Typography>
        ))}
      </Box>
    </AgentNote>
  );
}

/** The module or the product level the page holds that holds a unit; null for none. */
function holderStore(cascades: CascadesPageValue, unitId: string): Store | null {
  for (const { id } of cascades.scopes) {
    const store = cascades.scopeStore(id);
    if (store?.unitState(unitId) != null) return store;
  }
  return null;
}

/**
 * The ways to act on a thread's cascade from the thread, each null while it
 * is not open: going through it while it is not parked and holds a unit,
 * has an open finding, choice or pointer, or proposes a unit, once `leave`
 * closes the overlays the thread shows in; and parking it while it holds a
 * unit. The thread's button, its menu and its keys all act through these.
 */
function cascadeActions(
  cascades: CascadesPageValue,
  threadId: string,
  parkPrompt: ParkPromptValue,
  start: (place: ThreadPlace, groupId?: string) => void,
  leave: () => void,
): { goThrough: ((groupId?: string) => void) | null; park: (() => void) | null } {
  const scopeId = cascades.scopes.find(({ id }) => cascades.scopeStore(id)?.threads.some((thread) => thread.id === threadId))?.id ?? null;
  const cascade = scopeId == null ? null : cascades.view.cascades.find((each) => each.scopeId === scopeId && each.threadId === threadId);
  if (scopeId == null || cascade == null) return { goThrough: null, park: null };
  const place = { scopeId, threadId };
  const holdsAny = Object.values(cascades.view.holds).some((holder) => holder.scopeId === scopeId && holder.threadId === threadId);
  const goesThrough = cascade.parked == null && (holdsAny || cascade.notes.length > 0 || cascade.proposed.length > 0);
  const store = cascades.scopeStore(scopeId);
  const label = store == null ? "This thread" : `the thread on ${store.registerLabel(cascade.register)}`;
  return {
    goThrough: goesThrough
      ? (groupId) => {
          leave();
          start(place, groupId);
        }
      : null,
    park: cascade.parkable ? () => parkPrompt.ask({ threads: [{ ...place, label, parkable: true }], why: "Parking sets its unsigned changes aside and stops its cascade holding, so other work can go ahead." }) : null,
  };
}

/** In an open thread's title bar: the way to go through its cascade, while it is open. */
const CascadeActions = observer(function CascadeActions({ threadId, parkPrompt }: { threadId: string; parkPrompt: ParkPromptValue }) {
  const cascades = useCascades();
  const goingThrough = useGoingThrough();
  const { goThrough } = cascadeActions(cascades, threadId, parkPrompt, goingThrough.start, useLeave());
  if (goThrough == null) return null;
  return (
    <ActionTooltip name="Go through" shortcut={goThroughShortcut}>
      <IconButton size="small" color="primary" aria-label="Go through" onClick={() => goThrough()}>
        <PlaylistPlay fontSize="small" />
      </IconButton>
    </ActionTooltip>
  );
});

/** Beside an open thread's send button, while it proposes units: signing them all in one act, saying how many they are. */
function SignReviewed({ cascade }: { cascade: CascadeView }) {
  const cascades = useCascades();
  const { length } = cascade.proposed;
  return (
    <Tooltip title={length === 1 ? "The last review found nothing wrong with it, and it hasn't changed since." : `The last review found nothing wrong with these ${length}, and they haven't changed since.`}>
      <Button size="small" variant="contained" color="success" onClick={() => signProposed((unitId) => holderStore(cascades, unitId), cascade)}>
        Sign reviewed ({length})
      </Button>
    </Tooltip>
  );
}

/**
 * In an open thread's expanded details: what its cascade holds, with how many of
 * its units the spec owner can sign now, kept up to date as they sign,
 * each count opening going through it at the group that lists what it
 * counts; while it is parked, that it is, and the one way to unpark it; and
 * each request to park made in it, open to the spec owner's decision until
 * they decide it. While a cascade is gone through, none of these changes
 * anything, so none is offered.
 */
const CascadeSummary = observer(function CascadeSummary({ threadId, parkPrompt, locked, goneThrough }: { threadId: string; parkPrompt: ParkPromptValue; locked: boolean; goneThrough: boolean }) {
  const cascades = useCascades();
  const { scopeStore } = cascades;
  const goingThrough = useGoingThrough();
  const leave = useLeave();
  const scopeId = cascades.scopes.find(({ id }) => scopeStore(id)?.threads.some((thread) => thread.id === threadId))?.id ?? null;
  const place = scopeId == null ? null : { scopeId, threadId };
  const cascade = useCascade(place);
  if (place == null || cascade == null) return null;
  const store = scopeStore(place.scopeId);
  const count = (kind: NoteView["body"]["kind"]) => cascade.notes.filter(({ body }) => body.kind === kind).length;
  const firstPointer = cascade.notes.find(({ body }) => body.kind === "pointer");
  // Each count opens going through at the group that lists what it counts: the pointers at the first of them.
  const stats = [
    { label: "changed", count: cascade.changed.length, groupId: "changed" },
    { label: "signable", count: signableHeld(cascades, place).length, groupId: SIGNABLE_GROUP },
    { label: count("finding") === 1 ? "finding" : "findings", count: count("finding"), groupId: "findings" },
    { label: count("choice") === 1 ? "choice" : "choices", count: count("choice"), groupId: "choices" },
    { label: count("pointer") === 1 ? "pointer" : "pointers", count: count("pointer"), groupId: firstPointer == null ? "" : pointerGroupId(firstPointer.id) },
    { label: "proposed", count: cascade.proposed.length, groupId: "proposed" },
  ].filter((stat) => stat.count > 0);
  const { goThrough } = cascadeActions(cascades, threadId, parkPrompt, goingThrough.start, leave);
  const label = store?.threads.find(({ id }) => id === threadId) == null ? "" : `the thread on ${store!.registerLabel(cascade.register)}`;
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
    <Stack spacing={0.5} sx={{ width: "100%" }}>
      {/* While it is gone through, its groups count what the summary would. */}
      {!goneThrough && stats.length > 0 && (
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(76px, 1fr))", gap: 0.75 }}>
        {stats.map(({ label: statLabel, count: shown, groupId }) => (
          <ButtonBase
            key={statLabel}
            disabled={goThrough == null || locked}
            aria-label={`Go through ${shown} ${statLabel}`}
            onClick={() => goThrough?.(groupId)}
            sx={{
              display: "block",
              textAlign: "left",
              px: 1,
              py: 0.5,
              borderRadius: 1,
              border: 1,
              borderColor: "divider",
              bgcolor: "action.hover",
              minWidth: 0,
              "&:hover": { borderColor: "primary.main" },
              "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main" },
            }}
          >
            <Typography variant="subtitle2" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
              {shown}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", lineHeight: 1.3 }}>
              {statLabel}
            </Typography>
          </ButtonBase>
        ))}
      </Box>
      )}
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap", "&:empty": { display: "none" } }}>
        {cascade.parked != null && <Chip size="small" color="warning" label={`Parked: ${counted(cascade.parked.changes, "change", "changes")} set aside`} />}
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

/** The groups of the cascade's front, in order, each with what its lines offer. */
const FRONT_GROUPS = [
  { state: "to write", label: "To write" },
  { state: "to review", label: "To review" },
  { state: "to sign", label: "To sign" },
] as const;

/** A button of the cascade's front with a tooltip saying what it does; a disabled button shows no tooltip of its own, so the tooltip is on what holds it. */
function FrontButton({ title, label, disabled, onClick }: { title: string; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <Tooltip title={title}>
      <Box component="span" sx={{ display: "inline-flex" }}>
        <Button size="small" variant="text" disabled={disabled} sx={{ minWidth: 0, px: 0.75 }} onClick={onClick}>
          {label}
        </Button>
      </Box>
    </Tooltip>
  );
}

/**
 * In an open thread's details: the front of its cascade, for each module or
 * the product level its earliest stage and each other register where it has
 * work, to sign or to write, on signed ground; grouped under To write, To
 * review and To sign, as where the work stands there, each group shown while
 * it has a line. Each line has a tooltip saying what is pending there, and
 * going through what can be signed there opens from it, or moves there
 * while that cascade is gone through. A To write line asks an agent to write
 * it, in the thread's message box and with its own choice of agent, and
 * "Write all" asks for every one; with a choice open there, the choice of
 * agent stays closed until the spec owner has filled in their choice and
 * sends it. A To review line opens the thread's own
 * Review panel on it. The spec owner marks a register's work done, or not.
 * The asks are off whenever the thread's own Send or Review are, and
 * marking is off while a cascade is gone through.
 */
export const CascadeFront = observer(function CascadeFront({ threadId, locked, goneThrough }: { threadId: string; locked: boolean; goneThrough: boolean }) {
  const cascades = useCascades();
  const goingThrough = useGoingThrough();
  const leave = useLeave();
  const scopeId = cascades.scopes.find(({ id }) => cascades.scopeStore(id)?.threads.some((thread) => thread.id === threadId))?.id ?? null;
  if (scopeId == null) return null;
  const place = { scopeId, threadId };
  const lines = threadFront(cascades, place);
  if (lines.length === 0) return null;
  const writes = canWriteInThread(threadId);
  const reviews = cascades.askToReview?.can(place) === true;
  // A request with a choice to fill in stays in the box, the choice of agent closed, until the spec owner has made it.
  const write = (asked: readonly FrontView[]) => {
    const { text, decide } = writeRequest(cascades, place, asked);
    writeInThread(threadId, text, !decide);
  };
  const mark = (line: FrontView, done: boolean) =>
    attempt(() => cascades.client.markRegisterDone(scopeId, threadId, { scopeId: line.scopeId, register: line.register }, done), done ? "It could not be marked done." : "Its done mark could not be cleared.");
  const toWrite = lines.filter(({ state }) => state === "to write");
  return (
    <Stack spacing={0.25} sx={{ width: "100%", alignItems: "stretch" }}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5 }}>
        Cascade front
      </Typography>
      {FRONT_GROUPS.map(({ state, label: groupLabel }) => {
        const inGroup = lines.filter((line) => line.state === state);
        if (inGroup.length === 0) return null;
        return (
          <Stack key={state} spacing={0} role="group" aria-label={groupLabel}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1, minHeight: 28 }}>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                {groupLabel}
              </Typography>
              {state === "to write" && <FrontButton title="Ask an agent to write every register to write, in the thread's message box" label="Write all" disabled={!writes} onClick={() => write(toWrite)} />}
            </Stack>
            {inGroup.map((line) => {
              const label = frontLabel(cascades, line);
              const pending = frontSummary(cascades, line);
              return (
                <Stack key={registerKey(line.scopeId, line.register)} direction="row" sx={{ alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
                  <Tooltip
                    placement="right"
                    title={
                      <>
                        {pending.map((each) => (
                          <Box key={each}>{each}</Box>
                        ))}
                      </>
                    }
                  >
                    <Box component="span" sx={{ display: "inline-flex", mr: "auto" }}>
                      <Button
                        size="small"
                        disabled={locked && !goneThrough}
                        aria-label={`Go through what you can sign in ${label}`}
                        sx={{ textTransform: "none", justifyContent: "flex-start", textAlign: "left" }}
                        onClick={() => {
                          if (goneThrough) {
                            goingThrough.goTo(SIGNABLE_GROUP, line);
                            return;
                          }
                          leave();
                          goingThrough.start(place, SIGNABLE_GROUP, line);
                        }}
                      >
                        {label}
                      </Button>
                    </Box>
                  </Tooltip>
                  {state === "to write" && <FrontButton title={`Ask an agent to write ${label}, in the thread's message box`} label="Write" disabled={!writes} onClick={() => write([line])} />}
                  {state === "to review" && (
                    <FrontButton title={`Ask an agent to review ${label}`} label="Review" disabled={!reviews} onClick={() => cascades.askToReview?.open(place, { scopeId: line.scopeId, register: line.register })} />
                  )}
                  {line.done ? (
                    <FrontButton title={`The work in ${label} is not done: clear its done mark`} label="Not done" disabled={locked} onClick={() => mark(line, false)} />
                  ) : (
                    <FrontButton title={`The work in ${label} is done: mark it, so it is ready for review`} label="Mark as done" disabled={locked} onClick={() => mark(line, true)} />
                  )}
                </Stack>
              );
            })}
          </Stack>
        );
      })}
    </Stack>
  );
});

/** On a register's button in the register panel: a dot while it is at the front of the open cascades in the module, the earliest stage or another register where they have work to sign or to write whose every item it rests on is signed. */
const StageTurnDot = observer(function StageTurnDot({ register }: { register: string }) {
  const cascades = useCascades();
  const { module, workflow } = useWorkflowView();
  // The register panel lists the registers of the module the page shows.
  const scopeId = cascades.scopes.find(({ id }) => Object.is(cascades.scopeStore(id), module))?.id;
  if (scopeId == null || !openFront(cascades).has(registerKey(scopeId, register))) return null;
  return (
    <Tooltip title="Cascade front: work here to sign or to write next">
      <Box component="span" aria-label="Cascade front: work here to sign or to write next" sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: "warning.main", flexShrink: 0 }} />
    </Tooltip>
  );
});

/**
 * Under a thread message that is a Review answer, that it is; and, while a
 * finding or a choice it gave is still open, "Address", which writes in the
 * thread's message box the request to address them, below anything typed,
 * then opens the choice of agent; with a choice in it, the choice of agent
 * stays closed until the spec owner has filled in their choice and sends it.
 * Off whenever the thread's message box takes no message.
 */
export const MessageNote = observer(function MessageNote({ threadId, messageId }: { threadId: string; messageId: string }) {
  const cascades = useCascades();
  const cascade = cascades.view.cascades.find((each) => each.threadId === threadId && each.reviewAnswers.includes(messageId));
  if (cascade == null) return null;
  const request = addressRequest(cascades, { scopeId: cascade.scopeId, threadId }, messageId);
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap", alignSelf: "flex-start" }}>
      <Chip size="small" color="success" variant="outlined" icon={<FactCheck />} label="Review answer" />
      {request != null && (
        <Tooltip title={request.decide ? "Write the request to address what this answer found in the message box, with a line for each of your choices to fill in" : "Ask an agent to address what this answer found, in the thread's message box"}>
          <Box component="span" sx={{ display: "inline-flex" }}>
            <Button size="small" variant="outlined" disabled={!canWriteInThread(threadId)} onClick={() => writeInThread(threadId, request.text, !request.decide)}>
              Address
            </Button>
          </Box>
        </Tooltip>
      )}
    </Stack>
  );
});

/**
 * The lock of the page while the spec owner goes through a cascade: it
 * offers a signature and editing only on the units that cascade holds, by
 * `holds` read when asked, and messages only in its thread; none while
 * nothing is gone through. Every other rule on signing and editing a unit
 * still applies.
 */
export function lockFor(place: ThreadPlace | null, holds: () => CascadesView["holds"]): WorkflowSlots["lock"] {
  if (place == null) return null;
  const heldHere = (unitId: string) => {
    const holder = holds()[unitId];
    return holder != null && holder.scopeId === place.scopeId && holder.threadId === place.threadId;
  };
  return { signable: heldHere, edits: heldHere, allows: (threadId) => threadId === place.threadId };
}

/**
 * Cascades' parts of the workflow's unit, thread and message views, after
 * those the slots already hold: the thread holding a unit, the findings and
 * choices open on it, a thread's cascade with the ways to go through it,
 * sign what it proposes, park and unpark it, the Review answers, and the
 * lock while a cascade is gone through. A parked thread takes no message,
 * nor does a frozen one, and no thread opens on a unit a cascade holds. A
 * resolved thread shows among the resolved threads of each item its
 * cascade changed. Nothing shows in a preview of an earlier state.
 */
export default function CascadesWorkflowSlots({ children }: { children: ReactNode }) {
  const cascades = useCascades();
  const outer = useWorkflowSlots();
  /** Going through: where, from where, the group chosen, and the group gone through as it was last shown, kept in place until another is chosen. */
  const [going, setGoing] = useState<{ place: ThreadPlace; from: ReturnType<typeof shownFocus>; groupId: string | null; at: RegisterPlace | null; kept: Group | null } | null>(null);
  const goingThroughPlace = going?.place ?? null;
  const goingThroughAt = going?.at ?? null;
  const [parking, setParking] = useState<ParkAsk | null>(null);
  const groups = useCascadeGroups(goingThroughPlace, going?.kept ?? null);
  const chosenId = going?.kept?.id ?? going?.groupId ?? null;
  const group = going == null ? null : (groups.find(({ id }) => id === chosenId) ?? groups[0] ?? null);
  // The group gone through keeps each unit it shows in place, such as one signed meanwhile, until the spec owner chooses another group or ends.
  if (going != null && group != null && !sameGroup(going.kept, group)) setGoing({ ...going, kept: group });
  const goingThrough = useMemo<GoingThroughValue>(
    () => ({
      place: goingThroughPlace,
      groupId: going?.groupId ?? null,
      start: (place, groupId, at) => setGoing({ place, from: shownFocus(), groupId: groupId ?? null, at: at ?? null, kept: null }),
      chooseGroup: (groupId) => setGoing((current) => (current == null ? null : { ...current, groupId, kept: null })),
      goTo: (groupId, at) => setGoing((current) => (current == null ? null : { ...current, groupId, at: { ...at }, kept: null })),
      // Ending goes back to where going through started; on its thread's register, with the thread open again.
      end: () => {
        setGoing(null);
        if (going == null) return;
        const { place, from } = going;
        const thread = cascades.scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
        if (thread != null && (from == null || (from.scopeId === place.scopeId && from.register === thread.register))) {
          requestPlace({ scopeId: place.scopeId, register: thread.register, unitId: threadPlace(thread) }, { leavePreview: true, message: { threadId: thread.id, index: thread.messages.length - 1 } });
        } else if (from != null) {
          requestPlace(from, { leavePreview: true });
        }
      },
    }),
    [going, goingThroughPlace, cascades],
  );
  const shownAlone = useMemo(() => (group == null ? null : { units: new Set(group.unitIds), scopes: scopesHolding(cascades, group.unitIds) }), [group, cascades]);
  const parkPrompt = useMemo<ParkPromptValue>(() => ({ ask: setParking }), []);
  // A change of the spec owner's that would make cascades' Holds overlap is refused; the page offers to park them in one step.
  useEffect(() => {
    cascades.client.setParkOffer((threads) => setParking({ threads, why: "Your change would change, put out of date or build on what these threads' cascades hold, so it was refused. Park them, then make it again." }));
    return () => cascades.client.setParkOffer(null);
  }, [cascades.client]);
  const slots = useMemo<WorkflowSlots>(() => {
    const parked = new Set(cascades.view.cascades.flatMap(({ threadId, parked: set }) => (set == null ? [] : [threadId])));
    return {
      ...outer,
      registerThreads: (props) => (
        <>
          {outer.registerThreads?.(props)}
          {!props.preview && <HeldThreads register={props.register} />}
        </>
      ),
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
      // While a cascade is gone through, nothing acts on a thread's cascade.
      threadActions: (props) => (
        <>
          {outer.threadActions?.(props)}
          {!props.preview && goingThroughPlace == null && <CascadeActions threadId={props.threadId} parkPrompt={parkPrompt} />}
        </>
      ),
      threadMenu: (props) => {
        const entries = outer.threadMenu?.(props) ?? [];
        const park = props.preview || goingThroughPlace != null ? null : cascadeActions(cascades, props.threadId, parkPrompt, goingThrough.start, () => {}).park;
        if (park == null) return entries;
        return [
          ...entries,
          <MenuItem key="park" onClick={() => { props.close(); park(); }}>
            <ListItemIcon><PauseCircleOutlined fontSize="small" /></ListItemIcon>
            <ListItemText sx={{ mr: 3 }}>Park</ListItemText>
            <ShortcutLabel shortcut={parkShortcut} />
          </MenuItem>,
        ];
      },
      // While another cascade is gone through, what this one proposes is not signed.
      threadNext: (props) => {
        const next = outer.threadNext?.(props) ?? null;
        const cascade = cascades.view.cascades.find(({ threadId }) => threadId === props.threadId);
        if (props.preview || cascade?.offered !== true || (goingThroughPlace != null && goingThroughPlace.threadId !== props.threadId)) return next;
        return (
          <>
            {next}
            <SignReviewed cascade={cascade} />
          </>
        );
      },
      threadUnfinished: (threadId) => outer.threadUnfinished?.(threadId) === true || cascades.view.cascades.some((cascade) => cascade.threadId === threadId && cascade.unfinished),
      thread: (props) => (
        <>
          {outer.thread?.(props)}
          {!props.preview && <CascadeSummary threadId={props.threadId} parkPrompt={parkPrompt} locked={goingThroughPlace != null} goneThrough={goingThroughPlace?.threadId === props.threadId} />}
          {!props.preview && <CascadeFront threadId={props.threadId} locked={goingThroughPlace != null} goneThrough={goingThroughPlace?.threadId === props.threadId} />}
        </>
      ),
      registerBadge: (props) => (
        <>
          {outer.registerBadge?.(props)}
          {!props.preview && <StageTurnDot register={props.register} />}
        </>
      ),
      message: (props) => (
        <>
          {outer.message?.(props)}
          {!props.preview && <MessageNote threadId={props.threadId} messageId={props.messageId} />}
        </>
      ),
      // While the spec owner goes through a cascade, the page offers nothing but messages in its thread and signing and editing what it holds.
      lock: lockFor(goingThroughPlace, () => cascades.view.holds),
      threadKey: (threadId, event, leave) => {
        if (outer.threadKey?.(threadId, event, leave) === true) return true;
        if (goingThroughPlace != null) return false;
        const { goThrough, park } = cascadeActions(cascades, threadId, parkPrompt, goingThrough.start, leave);
        const act = matchesShortcut(goThroughShortcut, event) ? goThrough : matchesShortcut(parkShortcut, event) ? park : null;
        act?.();
        return act != null;
      },
      shownAlone,
      dock: () => (goingThroughPlace == null ? (outer.dock?.() ?? null) : <GoingThroughPanel place={goingThroughPlace} groups={groups} group={group} startAt={goingThroughAt} />),
      threadClosed: (threadId) => {
        if (parked.has(threadId)) return PARKED;
        const holder = cascades.view.frozen[threadId];
        return holder != null ? String(frozenText(holder.label)) : (outer.threadClosed?.(threadId) ?? null);
      },
      resolvedThreads: (unitId) => [
        ...(outer.resolvedThreads?.(unitId) ?? []),
        ...(cascades.view.resolvedOn[unitId] ?? []).flatMap(({ scopeId, threadId }) => cascades.scopeStore(scopeId)?.threads.find(({ id }) => id === threadId) ?? []),
      ],
      unitClosed: (unitId) => {
        const holder = cascades.view.holds[unitId];
        return holder != null ? String(heldUnitText(holder.label)) : (outer.unitClosed?.(unitId) ?? null);
      },
    };
  }, [cascades, outer, goingThroughPlace, goingThroughAt, goingThrough, parkPrompt, shownAlone, groups, group]);
  return (
    <goingThroughContext.Provider value={goingThrough}>
      <workflowSlotsContext.Provider value={slots}>
        {children}
        {parking != null && <ParkPrompt ask={parking} onClose={() => setParking(null)} />}
      </workflowSlotsContext.Provider>
    </goingThroughContext.Provider>
  );
}
