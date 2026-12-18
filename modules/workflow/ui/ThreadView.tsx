"use client";

import { Close, OpenInNew, ViewSidebar } from "@mui/icons-material";
import { Chip, ClickAwayListener, Dialog, IconButton, Paper, Popper, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState, type ReactNode } from "react";

import type { WorkflowModule } from "../module";
import type { Thread } from "../threads";
import { threadPlace } from "../units";
import { type MessagePlace, useNamingModule, useWorkflowView } from "./context";
import { LeaveProvider, useLeaving } from "./leaving";
import { useWaitsForSpecOwner, useWorkflowSlots } from "./slots";
import ThreadPanel from "./ThreadPanel";

/** How an opened thread shows: over the register beside its card, docked at the right edge, or over the whole screen. */
export type ThreadForm = "overlay" | "docked" | "full";

const FORM_KEY = "requireganizer.threadForm";

/** Whether threads open docked, remembered in this browser until the dock is closed. */
export function useThreadForm(): [Exclude<ThreadForm, "full">, (form: Exclude<ThreadForm, "full">) => void] {
  const [form, setForm] = useState<Exclude<ThreadForm, "full">>(() => {
    try {
      return window.localStorage.getItem(FORM_KEY) === "docked" ? "docked" : "overlay";
    } catch {
      return "overlay";
    }
  });
  const choose = (next: Exclude<ThreadForm, "full">) => {
    setForm(next);
    try {
      window.localStorage.setItem(FORM_KEY, next);
    } catch {
      // The choice then lasts only while the page is open.
    }
  };
  return [form, choose];
}

/** Space kept between the overlay and the window's edge, and the least height worth opening below the card. */
const OVERLAY_MARGIN = 16;
const OVERLAY_MIN_HEIGHT = 360;

/** A clicked thread button opens its own thread, so a click on one never counts as a click away. */
export const THREAD_BUTTON = "data-thread-button";

/** The threads at a place, as `threadPlace` names it: a unit's, one thread on the register itself, or those of a unit that is gone. */
export function threadsAt(module: WorkflowModule, register: string, place: string): readonly Thread[] {
  return module.unitState(place) != null ? module.threadsOf(place) : module.threadsOfRegister(register).filter((thread) => threadPlace(thread) === place);
}

/** What the threads at a place are on: the unit, named from `naming`, the register itself, or the unit that is gone. */
function placeLabel(module: WorkflowModule, naming: WorkflowModule, place: string, threads: readonly Thread[]): string {
  if (module.unitState(place) != null) return naming.unitShownLabel(place);
  const first = threads[0];
  if (first?.unitId == null) return "the register";
  return first.removedUnit == null ? module.unitShownLabel(first.unitId) : `${first.removedUnit.name}, removed`;
}

/**
 * The threads at one place, opened from its card, or with no place the box
 * that opens a thread on the register: their messages, the reply or message
 * request box, and controls to dock the overlay and to close. The docked
 * form is the page's side panel.
 */
const ThreadView = observer(function ThreadView({
  register,
  place,
  form,
  anchor,
  editable,
  autoFocus,
  focusMessage,
  onMessageFocused,
  onShow,
  onDock,
  onGoTo,
  title,
  onClose,
}: {
  register: string;
  /** Where the threads shown are, as `threadPlace` names it; null for the box that opens a thread on the register. */
  place: string | null;
  form: ThreadForm;
  /** Where the overlay shows: the card's actions. */
  anchor: HTMLElement | null;
  editable: boolean;
  autoFocus: boolean;
  /** A message to show and focus, such as the one an item was opened from. */
  focusMessage: MessagePlace | null;
  onMessageFocused: () => void;
  /** Show the threads at another place, such as the thread just opened on the register. */
  onShow: (place: string) => void;
  /** Dock the overlay at the right; without it, the overlay offers no docking. */
  onDock?: () => void;
  /** Go to where the thread is, for threads opened away from their register, once the thread and the overlays around it close; the overlay offers it in place of docking. */
  onGoTo?: () => void;
  /** What the overlay is titled, such as the thread named with its module when opened away from its register; by default what the thread is on. */
  title?: string;
  /** Closes the thread; closing the docked form also undocks, so the next thread opens beside its card. */
  onClose: () => void;
}) {
  const { module, preview } = useWorkflowView();
  const naming = useNamingModule();
  const slots = useWorkflowSlots();
  const waitsForSpecOwner = useWaitsForSpecOwner();
  // Leaving from the thread closes it, unless it is docked, which stays beside the page.
  const leave = useLeaving(form === "docked" ? () => {} : onClose);
  const threads = place == null ? [] : threadsAt(module, register, place);
  const open = threads.find(({ resolution }) => resolution == null) ?? null;
  const onUnit = place != null && module.unitState(place) != null;
  if (place != null && !onUnit && threads.length === 0) return null;
  const body = (
    <LeaveProvider value={leave}>
      <Stack spacing={1} sx={{ p: 1.5, minHeight: 0, height: form === "overlay" ? undefined : "100%", maxHeight: "inherit" }}>
        <Stack direction="row" sx={{ alignItems: "center", gap: 0.5 }}>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexGrow: 1, minWidth: 0 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
              {title ?? (place == null ? "New thread on the register" : `Thread on ${placeLabel(module, naming, place, threads)}`)}
            </Typography>
            {open != null && waitsForSpecOwner(open) && <Chip size="small" color="warning" label="Waits for you" />}
          </Stack>
          {open != null && slots.threadActions?.({ threadId: open.id, preview: preview != null })}
          {onGoTo != null ? (
            <Tooltip title="Go to the thread">
              <IconButton
                size="small"
                onClick={() => {
                  leave();
                  onGoTo();
                }}
              >
                <OpenInNew fontSize="small" />
              </IconButton>
            </Tooltip>
          ) : (
            form === "overlay" &&
            onDock != null && (
              <Tooltip title="Dock at the right">
                <IconButton size="small" onClick={onDock}><ViewSidebar fontSize="small" /></IconButton>
              </Tooltip>
            )
          )}
          <Tooltip title="Close (Esc)">
            <IconButton size="small" onClick={onClose}><Close fontSize="small" /></IconButton>
          </Tooltip>
        </Stack>
        <ThreadPanel
          key={place}
          register={register}
          unitId={onUnit ? place : null}
          opensOnRegister={place == null}
          threads={threads}
          editable={editable}
          autoFocus={autoFocus}
          focusMessage={focusMessage}
          onMessageFocused={onMessageFocused}
          onThreadStarted={(threadId) => onShow(threadPlace({ id: threadId, unitId: null }))}
          onClose={onClose}
        />
      </Stack>
    </LeaveProvider>
  );
  const closeOnEscape = (content: ReactNode) => (
    <Stack
      sx={{ minHeight: 0, height: "100%", maxHeight: "inherit" }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      {content}
    </Stack>
  );

  if (form === "full") {
    return <Dialog open fullScreen onClose={onClose}>{body}</Dialog>;
  }
  if (form === "docked") {
    return (
      <Paper square variant="outlined" sx={{ width: 420, flexShrink: 0, borderTop: 0, borderBottom: 0, borderRight: 0, minHeight: 0 }}>
        {closeOnEscape(body)}
      </Paper>
    );
  }
  // The overlay opens below the card's actions, or above them when too little of the window is left below, and never runs past the window.
  const anchorBox = anchor?.getBoundingClientRect() ?? null;
  const below = anchorBox == null ? 0 : window.innerHeight - anchorBox.bottom - OVERLAY_MARGIN;
  const above = anchorBox == null ? 0 : anchorBox.top - OVERLAY_MARGIN;
  const opensAbove = below < OVERLAY_MIN_HEIGHT && above > below;
  return (
    <Popper open={anchor != null} anchorEl={anchor} placement={opensAbove ? "top-start" : "bottom-start"} sx={{ zIndex: (theme) => theme.zIndex.modal }}>
      <ClickAwayListener
        mouseEvent="onMouseDown"
        touchEvent="onTouchStart"
        onClickAway={(event) => {
          if (event.target instanceof Element && event.target.closest(`[${THREAD_BUTTON}]`) != null) return;
          onClose();
        }}
      >
        <Paper elevation={8} sx={{ width: 480, maxWidth: "calc(100vw - 32px)", maxHeight: Math.min(window.innerHeight * 0.7, opensAbove ? above : below), display: "flex", flexDirection: "column" }}>
          {closeOnEscape(body)}
        </Paper>
      </ClickAwayListener>
    </Popper>
  );
});

export default ThreadView;
