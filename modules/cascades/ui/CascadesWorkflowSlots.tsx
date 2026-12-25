"use client";

import { FactCheck, PauseCircleOutlined, PlaylistPlay } from "@mui/icons-material";
import { Alert, Box, Button, ButtonBase, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Link, ListItemIcon, ListItemText, MenuItem, Stack, Tooltip, Typography, useTheme } from "@mui/material";
import { observer } from "mobx-react-lite";
import { usePathname } from "next/navigation";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { ActionTooltip, ShortcutLabel } from "actions/ActionHint";
import { goThroughShortcut, parkShortcut } from "actions/actions";
import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import InModule from "components/InModule";
import { attempt } from "components/notices";
import type { MovedFocus } from "history";
import { matchesShortcut } from "hooks/shortcuts";
import { howLongAgo } from "lib/elapsed";
import { giveFocus } from "lib/giveFocus";
import { requestPlace, shownFocus } from "lib/placeRequests";
import { useProject } from "projectContext";
import type { Store } from "store";
import { inListOrder, type Thread, threadPlace } from "workflow";
import { canWriteInThread, THREAD_BUTTON, ThreadRow, ThreadView, useLeave, useWorkflowSlots, useWorkflowView, type WorkflowSlots, workflowSlotsContext, writeInThread, WrittenText } from "workflow/ui";

import { frozenText, heldUnitText } from "../cascade";
import { FrontState, type FrontWork, type RegisterWork } from "../desk";
import type { RegisterAt, ThreadPlace } from "../record";
import { type CascadesView, type CascadeView, type NamedThread, type NoteView, type ParkRequestView, type ReachedThread, registerKey } from "../view";
import { AgentNote, CascadeNote } from "./AgentNote";
import { type CascadesPageValue, useCascade, useCascades } from "./context";
import { behind, blocked, frontLabel, offFront, openFront, registerInSentence, threadFront, toAddress, toSign, toUpdate, unitPlace, updateRequest, waitsFor } from "./front";
import { ALL_GROUP, BLOCKING_GROUP, type ChosenCascade, GoingThroughPanel, goingThroughContext, type GoingThroughValue, pointerGroupId, reveal, sameGroup, scopesHolding, SIGNABLE_GROUP, signableHeld, type StartPlace, TO_SIGN_GROUP, unitShownAt, useCascadeGroups, useGoingThrough, useStillThere } from "./GoingThrough";
import { signProposed } from "./signing";

/** What a parked thread says in place of a box for messages. */
const PARKED = "The thread is parked: it takes nothing but a request to unpark it.";

/** Open a thread, with the focus on one of its messages when `messageId` names one. */
function openThread({ scopeStore }: Pick<CascadesPageValue, "scopeStore">, place: { scopeId: string; threadId: string; messageId?: string | null }): void {
  const thread = scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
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
      <Button size="small" variant="contained" color="success" onClick={() => signProposed((unitId) => unitPlace(cascades, unitId)?.store ?? null, cascade.proposed)}>
        Sign reviewed ({length})
      </Button>
    </Tooltip>
  );
}

/** Ask an agent to update registers, in the thread's message box and with its own choice of agent; with a choice to make, the choice of agent stays closed until the spec owner has made it or left it to the agent. The thread's details, which lie over the box, collapse. */
function askToUpdate(cascades: CascadesPageValue, place: ThreadPlace, lines: readonly RegisterWork[], collapse: () => void): void {
  collapse();
  const { text, decide } = updateRequest(cascades, place, lines);
  writeInThread(place.threadId, text, !decide);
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

/** The group of the registers where the cascade waits for other registers of it, or for signatures outside it. */
const BLOCKED = "blocked";

/** The groups of the cascade's front, in order, each with its color. */
const FRONT_GROUPS = [
  { state: FrontState.NeedsAddressing, label: "Needs addressing", color: "error.main" },
  { state: FrontState.NeedsUpdate, label: "Needs update", color: "warning.main" },
  { state: FrontState.ReadyForReview, label: "Ready for review", color: "info.main" },
  { state: FrontState.ReadyToSign, label: "Ready to sign", color: "success.main" },
  { state: BLOCKED, label: "Blocked", color: "text.disabled" },
];

/** How tall the list of the cascade's front is, whatever it holds: about five registers, the rest scrolling. */
const FRONT_HEIGHT = 264;

/** How tall the name of a group of the cascade's front is, which stays in view over the rows of the group. */
const GROUP_NAME_HEIGHT = 34;

/** On a row of the cascade's front, the register it is of. */
const FRONT_REGISTER_ATTRIBUTE = "data-front-register";

/** A button of the cascade's front with a tooltip saying what it does; a disabled button shows no tooltip of its own, so the tooltip is on what holds it. The tooltips of the front name nothing to open, so the pointer passes through them and the list keeps scrolling under it. */
function FrontButton({ title, label, disabled, variant = "outlined", onClick }: { title: string; label: string; disabled: boolean; variant?: "outlined" | "text"; onClick: () => void }) {
  return (
    <Tooltip title={title} disableInteractive>
      <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
        <Button size="small" variant={variant} disabled={disabled} sx={{ py: 0.125 }} onClick={onClick}>
          {label}
        </Button>
      </Box>
    </Tooltip>
  );
}

/** The frame of a row of the cascade's front. No Tab stops at it, but it can take the focus, which the row of a register that waits for this one gives it. */
function FrontRowFrame({ at, children }: { at: RegisterAt; children: ReactNode }) {
  return (
    <Stack
      direction="row"
      tabIndex={-1}
      {...{ [FRONT_REGISTER_ATTRIBUTE]: registerKey(at.scopeId, at.register) }}
      sx={{
        alignItems: "center",
        gap: 1,
        px: 1.25,
        py: 0.75,
        borderTop: 1,
        borderColor: "divider",
        outline: "none",
        scrollMarginTop: GROUP_NAME_HEIGHT,
        "&:hover": { bgcolor: "action.hover" },
        "&:focus-visible": { boxShadow: (theme) => `inset 0 0 0 2px ${theme.vars.palette.primary.main}` },
      }}
    >
      {children}
    </Stack>
  );
}

/** A register that waits for others of the cascade: its name, and under it those to go to first, each of which leads to its own row. */
function WaitingRow({ at, label, after, onGoTo }: { at: RegisterAt; label: string; after: readonly { at: RegisterAt; name: string }[]; onGoTo: (at: RegisterAt) => void }) {
  return (
    <FrontRowFrame at={at}>
      <Box sx={{ minWidth: 0, color: "text.secondary" }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {label}
        </Typography>
        <Typography variant="caption" sx={{ display: "block", lineHeight: 1.4 }}>
          Waits for{" "}
          {after.map((each, index) => (
            <Fragment key={registerKey(each.at.scopeId, each.at.register)}>
              {index === 0 ? "" : index === after.length - 1 ? " and " : ", "}
              <Link component="button" variant="caption" underline="hover" sx={{ lineHeight: "inherit", textAlign: "left", verticalAlign: "baseline" }} onClick={() => onGoTo(each.at)}>
                {each.name}
              </Link>
            </Fragment>
          ))}
        </Typography>
      </Box>
    </FrontRowFrame>
  );
}

/**
 * One register of the cascade's front: its name, which goes through what
 * `goesThrough` says, under it what its one action acts on, and that action.
 */
function FrontRow({ at, label, pending, disabled, goesThrough, onGoThrough, action }: { at: RegisterAt; label: string; pending: readonly string[]; disabled: boolean; goesThrough: string; onGoThrough: () => void; action: ReactNode }) {
  return (
    <FrontRowFrame at={at}>
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Tooltip title={goesThrough} disableInteractive>
          <Box component="span" sx={{ display: "flex", minWidth: 0 }}>
            <ButtonBase
              disabled={disabled}
              onClick={onGoThrough}
              sx={{ justifyContent: "flex-start", textAlign: "left", minWidth: 0, borderRadius: 0.5, "&:hover": { textDecoration: "underline" }, "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main" } }}
            >
              <Typography component="span" variant="body2" sx={{ fontWeight: 600 }}>
                {label}
              </Typography>
            </ButtonBase>
          </Box>
        </Tooltip>
        {pending.length > 0 && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.4 }}>
            {pending.join(" · ")}
          </Typography>
        )}
      </Box>
      {action}
    </FrontRowFrame>
  );
}

/**
 * In an open thread's details: the front of its cascade, the registers where
 * its work can be done now; in a list of a fixed height that scrolls, grouped
 * under Needs addressing, Needs update and Ready for review, as whose turn it
 * is there, each group shown while it has a register; with, under Needs
 * addressing, the registers off the front with a finding or a choice to
 * address, and, under Ready to sign, every register with something reviewed
 * to sign, listed there too while something else is left in it; and, under
 * Blocked, each register that waits for others of the cascade, with those
 * to go to first, each leading to its own row, and each register with no
 * other row where the cascade waits only for signatures on items outside
 * it, which it goes through. Each other row says how much its action acts
 * on, and nothing else; going through what can be signed there opens from
 * its name, or moves there while that cascade is gone through. One that
 * needs addressing or an update asks an agent for it, in the thread's
 * message box and with its own choice of agent, one that needs both asks for
 * both, and "Address all" and "Update all" ask for every one in their group;
 * with a choice open there, the choice of agent stays closed until the spec
 * owner has made theirs, or left it to the agent, and sends it. One ready for review opens the thread's own Review panel on it.
 * One ready to sign signs in one act what was reviewed there; what can only
 * be signed one by one is on a line of its own, which goes through it. The
 * asks are off whenever the thread's own Send or Review are, and each
 * collapses the thread's details, which lie over where it goes on.
 */
export const CascadeFront = observer(function CascadeFront({ threadId, locked, goneThrough, collapse }: { threadId: string; locked: boolean; goneThrough: boolean; collapse: () => void }) {
  const cascades = useCascades();
  const goingThrough = useGoingThrough();
  const leave = useLeave();
  const theme = useTheme();
  const list = useRef<HTMLDivElement>(null);
  const scopeId = cascades.scopes.find(({ id }) => cascades.scopeStore(id)?.threads.some((thread) => thread.id === threadId))?.id ?? null;
  if (scopeId == null) return null;
  const place = { scopeId, threadId };
  // What is found off the front is addressed as what is found at it.
  const lines = [...threadFront(cascades, place), ...offFront(cascades, place).map((line): FrontWork => ({ ...line, state: FrontState.NeedsAddressing }))];
  const signs = toSign(cascades, place);
  const waiting = behind(cascades, place);
  const waits = blocked(cascades, place);
  if (lines.length === 0 && signs.length === 0 && waiting.length === 0 && waits.length === 0) return null;
  const writes = canWriteInThread(threadId);
  const reviews = cascades.askToReview?.can(place) === true;
  /** Open the thread's own Review panel on a register, beside the message box the details lie over. */
  const review = ({ scopeId: reviewedIn, register }: RegisterWork) => {
    collapse();
    cascades.askToReview?.open(place, { scopeId: reviewedIn, register });
  };
  const goThrough = (at: StartPlace, groupId = SIGNABLE_GROUP) => {
    if (goneThrough) {
      goingThrough.goTo(groupId, at);
      return;
    }
    leave();
    goingThrough.start(place, groupId, at);
  };
  const goThroughClosed = locked && !goneThrough;
  /** Sign in one act what was reviewed in one register. */
  const sign = (unitIds: readonly string[]) => {
    const chosen = new Set(unitIds);
    const proposed = cascades.view.cascades.find((cascade) => cascade.scopeId === scopeId && cascade.threadId === threadId)?.proposed ?? [];
    signProposed((unitId) => unitPlace(cascades, unitId)?.store ?? null, proposed.filter(({ unitId }) => chosen.has(unitId)));
  };
  /** A line of the front: its register, how much its action acts on, and the action. */
  const row = (at: RegisterAt, key: string, pending: readonly string[], action: (label: string) => ReactNode, { goesThrough, onGoThrough } = { goesThrough: "Go through what you can sign there", onGoThrough: () => goThrough(at) }) => {
    const label = frontLabel(cascades, at);
    return <FrontRow key={`${registerKey(at.scopeId, at.register)}:${key}`} at={at} label={label} pending={pending} disabled={goThroughClosed} goesThrough={goesThrough} onGoThrough={onGoThrough} action={action(label)} />;
  };
  const rowOf = (line: FrontWork): ReactNode[] => {
    const update = toUpdate(line);
    switch (line.state) {
      case FrontState.NeedsAddressing:
        // The "done" that answers what is found there speaks of everything left to write there, so it is all asked for at once.
        return [
          row(line, "address", [...toAddress(cascades, place, line), ...update], (label) => (
            <FrontButton
              title={`Ask an agent to address the findings and choices open in ${label}${update.length > 0 ? " and update what is out of date or not covered there" : ""}, in the thread's message box`}
              label={update.length > 0 ? "Address and update" : "Address"}
              disabled={!writes}
              onClick={() => askToUpdate(cascades, place, [line], collapse)}
            />
          )),
        ];
      case FrontState.NeedsUpdate:
        return [
          // With nothing out of date or uncovered, what is left is an agent's own changes there, which it has not said are done.
          row(line, "update", update.length > 0 ? update : ["Changes not marked done"], (label) => (
            <FrontButton title={`Ask an agent to update ${label}, in the thread's message box`} label="Update" disabled={!writes} onClick={() => askToUpdate(cascades, place, [line], collapse)} />
          )),
        ];
      case FrontState.ReadyForReview: {
        const count = cascades.askToReview?.count(place, line) ?? 0;
        return [row(line, "review", count > 0 ? [`${count} to review`] : [], (label) => <FrontButton title={`Ask an agent to review ${label}`} label="Review" disabled={!reviews} onClick={() => review(line)} />)];
      }
      case FrontState.ReadyToSign:
        // Listed with every other register that has something reviewed to sign.
        return [];
    }
  };
  const signRows = signs.flatMap((line) => [
    ...(line.together.length > 0
      ? [row(line, "sign", [`${line.together.length} to sign`], (label) => <FrontButton title={`Sign what was reviewed in ${label}`} label="Sign" disabled={goThroughClosed} onClick={() => sign(line.together)} />)]
      : []),
    ...(line.oneByOne.length > 0
      ? [row(line, "go through", [`${line.oneByOne.length} to sign one by one`], (label) => <FrontButton title={`Go through what was reviewed in ${label}, to sign it one by one`} label="Go through" disabled={goThroughClosed} onClick={() => goThrough(line, TO_SIGN_GROUP)} />)]
      : []),
  ]);
  /** Go to the first row of a register, with the focus on it. */
  const goToRow = (at: RegisterAt) => {
    const shown = list.current?.querySelector<HTMLElement>(`[${FRONT_REGISTER_ATTRIBUTE}="${CSS.escape(registerKey(at.scopeId, at.register))}"]`);
    if (shown == null) return;
    giveFocus(shown, { preventScroll: true });
    reveal(shown, theme.palette.warning.main, true);
  };
  const blockedRows = [
    ...waiting.map((line) => (
      <WaitingRow key={`${registerKey(line.scopeId, line.register)}:behind`} at={line} label={frontLabel(cascades, line)} after={line.after.map((at) => ({ at, name: registerInSentence(cascades, at) }))} onGoTo={goToRow} />
    )),
    ...waits.map((line) => {
      const show = () => goThrough({ unitIds: line.by }, BLOCKING_GROUP);
      return row(line, "blocked", [waitsFor(cascades, line)], (label) => <FrontButton title={`Show what has to be signed before ${label} can go on`} label="Show" disabled={goThroughClosed} onClick={show} />, { goesThrough: "Go through what has to be signed first", onGoThrough: show });
    }),
  ];
  return (
    <Box sx={{ width: "100%", border: 1, borderColor: "divider", borderRadius: 1, overflow: "hidden", bgcolor: "background.paper" }}>
      <Typography variant="subtitle2" sx={{ px: 1.25, py: 0.75, bgcolor: "action.hover" }}>
        Cascade front
      </Typography>
      {/* The scrollbar has a strip of its own: one lying over the list would go under the names that stay in view. */}
      <Box
        ref={list}
        sx={{
          height: FRONT_HEIGHT,
          overflowY: "auto",
          overscrollBehavior: "contain",
          borderTop: 1,
          borderColor: "divider",
          "&::-webkit-scrollbar": { width: 8 },
          "&::-webkit-scrollbar-thumb": { bgcolor: "action.disabled", borderRadius: 1 },
        }}
      >
        {FRONT_GROUPS.map(({ state, label: groupLabel, color }) => {
          const inGroup = lines.filter((line) => line.state === state);
          const rows = state === BLOCKED ? blockedRows : state === FrontState.ReadyToSign ? signRows : inGroup.flatMap(rowOf);
          if (rows.length === 0) return null;
          return (
            <Box key={state} role="group" aria-label={groupLabel} sx={{ "& + &": { borderTop: 1, borderColor: "divider" } }}>
              {/* The group's name stays in view while its registers scroll under it, a pixel past the top, so that none shows above it where the browser rounds. */}
              <Stack direction="row" sx={{ position: "sticky", top: "-1px", zIndex: 1, bgcolor: "background.paper", alignItems: "center", gap: 1, px: 1.25, minHeight: GROUP_NAME_HEIGHT }}>
                <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color, flexShrink: 0 }} />
                <Typography variant="caption" sx={{ fontWeight: 700 }}>
                  {groupLabel}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ mr: "auto" }}>
                  {rows.length}
                </Typography>
                {state === FrontState.NeedsAddressing && (
                  <FrontButton title="Ask an agent to address every register that needs addressing, in the thread's message box" label="Address all" variant="text" disabled={!writes} onClick={() => askToUpdate(cascades, place, inGroup, collapse)} />
                )}
                {state === FrontState.NeedsUpdate && (
                  <FrontButton title="Ask an agent to update every register that needs an update, in the thread's message box" label="Update all" variant="text" disabled={!writes} onClick={() => askToUpdate(cascades, place, inGroup, collapse)} />
                )}
              </Stack>
              {rows}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
});

/** On a register's button in the register panel: a dot while it is at the front of the open cascades in the module, as `openFront` gives it. */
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

/** Under a thread message that is a Review answer, that it is. */
export const MessageNote = observer(function MessageNote({ threadId, messageId }: { threadId: string; messageId: string }) {
  const cascades = useCascades();
  if (!cascades.view.cascades.some((each) => each.threadId === threadId && each.reviewAnswers.includes(messageId))) return null;
  return <Chip size="small" color="success" variant="outlined" icon={<FactCheck />} label="Review answer" sx={{ alignSelf: "flex-start" }} />;
});

/**
 * The lock of the page while the spec owner goes through a cascade: it
 * offers a signature and editing only on the units that cascade holds, by
 * `holds` read when asked, a signature also on the units of `blocking`, the
 * items outside it that are gone through because it waits for them, and
 * messages only in its thread; none while nothing is gone through. Every other rule on signing and editing a unit
 * still applies.
 */
export function lockFor(place: ThreadPlace | null, holds: () => CascadesView["holds"], blocking: readonly string[]): WorkflowSlots["lock"] {
  if (place == null) return null;
  const heldHere = (unitId: string) => {
    const holder = holds()[unitId];
    return holder != null && holder.scopeId === place.scopeId && holder.threadId === place.threadId;
  };
  return { signable: (unitId) => heldHere(unitId) || blocking.includes(unitId), edits: heldHere, allows: (threadId) => threadId === place.threadId };
}

/**
 * Go back to where going through a cascade started, in the project now,
 * which `scopeStore` gives, leaving a preview shown in its place: to its
 * thread, open again, while it is not resolved and that was on its
 * register or in a module gone since; else with the focus where it was, on
 * the register itself once the card that had it is gone. Nothing moves once
 * neither the thread nor that module is left to go to.
 */
function backToStart(scopeStore: CascadesPageValue["scopeStore"], { place, from }: ChosenCascade): void {
  const thread = scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
  const store = from == null ? null : scopeStore(from.scopeId);
  if (thread != null && thread.resolution == null && (from == null || store == null || (from.scopeId === place.scopeId && from.register === thread.register))) {
    openThread({ scopeStore }, place);
    return;
  }
  if (from == null || store == null) return;
  // The focus was on a unit, or on the card of a thread the register itself shows.
  const cardThere = from.unitId != null && (store.unitState(from.unitId)?.register === from.register || store.threadsOfRegister(from.register).some((each) => threadPlace(each) === from.unitId));
  requestPlace({ ...from, unitId: cardThere ? from.unitId : null }, { leavePreview: true });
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
export default observer(function CascadesWorkflowSlots({ children }: { children: ReactNode }) {
  const cascades = useCascades();
  const { activeProject, moduleStoreNow, reportFocus } = useProject();
  const projectId = activeProject?.id ?? null;
  const page = usePathname();
  const outer = useWorkflowSlots();
  const [chosen, setChosen] = useState<ChosenCascade | null>(null);
  // What is gone through, which the panel, the lock, the units shown alone and everything else read: what was chosen, while it is still there.
  const going = useStillThere(chosen) ? chosen : null;
  const goingThroughPlace = going?.place ?? null;
  const [parking, setParking] = useState<ParkAsk | null>(null);
  const groups = useCascadeGroups(goingThroughPlace, going?.kept ?? null);
  const chosenId = going?.kept?.id ?? going?.groupId ?? null;
  const group = going == null ? null : (groups.find(({ id }) => id === chosenId) ?? groups[0] ?? null);
  // The group gone through keeps each unit it shows in place, such as one signed meanwhile, until the spec owner chooses another group or ends; and going through it is at the unit it shows, however it came to that one.
  const goingThroughAt = going == null || group == null ? null : unitShownAt(cascades, group, going);
  if (going != null && group != null && (!sameGroup(going.kept, group) || going.at !== goingThroughAt)) setChosen({ ...going, kept: group, at: goingThroughAt });
  const goingThrough = useMemo<GoingThroughValue>(
    () => ({
      place: goingThroughPlace,
      groupId: going?.groupId ?? null,
      start: (place, groupId, at) => setChosen({ projectId, page, place, from: shownFocus(), groupId: groupId ?? null, at: at ?? null, kept: null }),
      chooseGroup: (groupId) => setChosen((current) => (current == null ? null : { ...current, groupId, at: null, kept: null })),
      goTo: (groupId, at) => setChosen((current) => (current == null ? null : { ...current, groupId, at, kept: null })),
      show: (unitId) => setChosen((current) => (current == null ? null : { ...current, at: { unitId } })),
      end: () => {
        setChosen(null);
        // Having left the page it started on, the spec owner stays where they went.
        if (chosen == null || chosen.projectId !== projectId || chosen.page !== page) return;
        backToStart(moduleStoreNow, chosen);
      },
    }),
    [chosen, going, goingThroughPlace, moduleStoreNow, projectId, page],
  );
  // Once what was chosen is no longer there, going through it ends as with its End button, so it stays ended should the thread come back.
  const { end } = goingThrough;
  useEffect(() => {
    if (chosen != null && going == null) end();
  }, [chosen, going, end]);
  /** Where a move in the history just put the focus, until the page shows it. */
  const [movedFocus, setMovedFocus] = useState<MovedFocus | null>(null);
  useEffect(() => {
    cascades.client.setGoingThrough({
      place: goingThroughPlace,
      exit: () => setChosen(null),
      show: setMovedFocus,
    });
    return () => cascades.client.setGoingThrough(null);
  }, [cascades.client, goingThroughPlace]);
  // It shows in the group gone through, or else in the first other one that has it, All before Blocking, which is then gone through. Once the move ended going through, it shows as anywhere else, after what `end` asked for.
  useEffect(() => {
    if (movedFocus == null) return;
    setMovedFocus(null);
    const { place, standsIn } = movedFocus;
    if (going == null) {
      requestPlace(place);
      return;
    }
    const { unitId } = place;
    const having = unitId == null || standsIn ? null : [group, ...[ALL_GROUP, BLOCKING_GROUP].map((id) => groups.find((each) => each.id === id))].find((each) => each?.unitIds.includes(unitId) === true);
    if (unitId == null || having == null) {
      // The focus stays where it is, so the project, which has it where the move put it, is told so.
      reportFocus(shownFocus());
      return;
    }
    setChosen({ ...going, groupId: having.id, at: { unitId }, kept: having === group ? going.kept : null });
  }, [movedFocus, going, group, groups, reportFocus]);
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
          {!props.preview && <CascadeFront threadId={props.threadId} locked={goingThroughPlace != null} goneThrough={goingThroughPlace?.threadId === props.threadId} collapse={props.collapse} />}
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
      // While the spec owner goes through a cascade, the page offers nothing but messages in its thread, signing and editing what it holds, signing what it waits for while that is gone through, and moves in the history.
      lock: lockFor(goingThroughPlace, () => cascades.view.holds, group?.id === BLOCKING_GROUP ? group.unitIds : []),
      threadKey: (threadId, event, leave) => {
        if (outer.threadKey?.(threadId, event, leave) === true) return true;
        if (goingThroughPlace != null) return false;
        const { goThrough, park } = cascadeActions(cascades, threadId, parkPrompt, goingThrough.start, leave);
        const act = matchesShortcut(goThroughShortcut, event) ? goThrough : matchesShortcut(parkShortcut, event) ? park : null;
        act?.();
        return act != null;
      },
      shownAlone,
      dock: () => (goingThroughPlace == null ? (outer.dock?.() ?? null) : <GoingThroughPanel place={goingThroughPlace} groups={groups} group={group} at={goingThroughAt} />),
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
});
