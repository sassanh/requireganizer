"use client";

import { ChevronRight, Close, DoneAll, ExpandMore, MoreHoriz, OpenInNew, ViewSidebar } from "@mui/icons-material";
import { Box, Chip, ClickAwayListener, Dialog, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Paper, Popper, type PopperProps, Slide, Stack, Tooltip, Typography, useMediaQuery } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ShortcutLabel } from "actions/ActionHint";
import { resolveShortcut } from "actions/actions";
import { isOverlayTarget, SHOWS_PROJECT } from "hooks/shortcuts";

import type { WorkflowModule } from "../module";
import type { Thread } from "../threads";
import { threadPlace } from "../units";
import { type MessagePlace, useNamingModule, useWorkflowView } from "./context";
import { useKeptFocus } from "./keptFocus";
import { LeaveProvider, useLeaving } from "./leaving";
import { resolveThread } from "./resolving";
import { Slot, useWaitsForSpecOwner, useWorkflowSlots } from "./slots";
import ThreadPanel from "./ThreadPanel";

/** How an opened thread shows: over the register beside its card, docked at the right edge, or over the whole screen. */
export type ThreadForm = "overlay" | "docked" | "full";

/** How long the thread's details take to slide down or back up, in milliseconds. */
const DETAILS_SLIDE_MS = 180;

/** Space kept between the overlay and the window's edge. */
const OVERLAY_MARGIN = 16;
/** The height the overlay may take in every window that has it; in a taller one, the share of the window it may take. */
const OVERLAY_HEIGHT = 480;
const OVERLAY_SHARE = 0.7;
/** What dims everything behind a thread opened over another overlay: a shadow without blur, wider than any window, so it takes no click. */
const DIMMED_BEHIND = "0 0 0 100vmax rgb(0 0 0 / 0.4)";

/** Where the overlay hangs: at its anchor while that is on the page, then at the place it last had there, such as once the row it is in leaves its list. */
function useAnchorPlace(anchor: HTMLElement | null) {
  return useMemo(() => {
    if (anchor == null) return null;
    let last = anchor.getBoundingClientRect();
    return {
      contextElement: anchor,
      getBoundingClientRect: () => {
        if (anchor.isConnected) last = anchor.getBoundingClientRect();
        return last;
      },
    };
  }, [anchor]);
}

type PopperInstance = PopperProps["popperRef"] extends Ref<infer Instance> | undefined ? Instance : never;

/**
 * How the overlay hangs at its anchor, whatever its height: below it, above
 * it where only there it fits, and where it fits on neither side, moved over
 * the anchor as far as the window needs. The side is chosen once, as it
 * opens, so it never jumps to the other as the thread in it grows. Gives
 * what the popper takes, the overlay, and the ref that takes it and follows its growth.
 */
function useOverlayPlacement(anchorPlace: ReturnType<typeof useAnchorPlace>) {
  const overlay = useRef<HTMLElement>(null);
  const popperRef = useRef<PopperInstance | null>(null);
  const popperOptions = useMemo(
    (): PopperProps["popperOptions"] => ({
      modifiers: [
        { name: "flip", options: { padding: OVERLAY_MARGIN } },
        { name: "preventOverflow", options: { altAxis: true, padding: OVERLAY_MARGIN } },
      ],
      onFirstUpdate: ({ placement }) =>
        void popperRef.current?.setOptions((options) => ({ ...options, placement: placement ?? options.placement, modifiers: [...(options.modifiers ?? []), { name: "flip", enabled: false }] })),
    }),
    // Another anchor is another opening, whose side is chosen anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [anchorPlace],
  );
  const overlayRef = useCallback((element: HTMLElement | null) => {
    overlay.current = element;
    if (element == null) return;
    const observer = new ResizeObserver(() => void popperRef.current?.update());
    observer.observe(element);
    return () => {
      observer.disconnect();
      overlay.current = null;
    };
  }, []);
  return { popperRef, popperOptions, overlay, overlayRef };
}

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

/** Whether a click on the title row was on one of its own controls, such as an action button or a menu one opened over the page, which acts by itself and does not expand or collapse the row. */
function onControl(event: { target: EventTarget; currentTarget: Element }): boolean {
  if (!(event.target instanceof Element)) return false;
  return !event.currentTarget.contains(event.target) || event.target.closest("button, a, input, [role='button']") !== event.currentTarget;
}

/** An open thread's More menu: the entries other modules add, such as parking it, then resolving it, whatever is left in it; nothing when there are none. */
const ThreadMenu = observer(function ThreadMenu({ threadId, editable }: { threadId: string; editable: boolean }) {
  const { module, preview } = useWorkflowView();
  const slots = useWorkflowSlots();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const entries = [
    ...(slots.threadMenu?.({ threadId, preview: preview != null, close }) ?? []),
    ...(editable
      ? [
          <MenuItem key="resolve" onClick={() => { close(); void resolveThread(module, threadId); }}>
            <ListItemIcon><DoneAll fontSize="small" /></ListItemIcon>
            <ListItemText sx={{ mr: 3 }}>Resolve</ListItemText>
            <ShortcutLabel shortcut={resolveShortcut} />
          </MenuItem>,
        ]
      : []),
  ];
  if (entries.length === 0) return null;
  return (
    <>
      <Tooltip title="More">
        <IconButton size="small" aria-label="More" aria-haspopup="menu" aria-expanded={anchor != null} onClick={(event) => setAnchor(event.currentTarget)}>
          <MoreHoriz fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={anchor != null} onClose={close}>
        {entries}
      </Menu>
    </>
  );
});

/** A thread's title on one line, cut short with an ellipsis where it runs longer, then shown whole in a tooltip while hovered. */
function OneLineTitle({ text }: { text: string }) {
  const element = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      title={text}
      open={open}
      onOpen={() => {
        const shown = element.current;
        setOpen(shown != null && shown.scrollWidth > shown.clientWidth);
      }}
      onClose={() => setOpen(false)}
      placement="bottom-start"
    >
      <Typography ref={element} variant="subtitle1" noWrap sx={{ fontWeight: 700, py: 0.25 }}>
        {text}
      </Typography>
    </Tooltip>
  );
}

/**
 * The threads at one place, opened from its card, or with no place the box
 * that opens a thread on the register: their messages, the reply or message
 * request box, and controls to dock the overlay and to close. The docked
 * form is the page's side panel. The title row is a band of its own above
 * the messages, which scroll under it. An open thread's shows one line:
 * a chevron at its left, pointing right while collapsed and down while
 * expanded, its title cut short with an ellipsis, and, at the top right,
 * whether it waits for the spec owner, and its buttons. A
 * click or tap anywhere on it but on its buttons expands it: a panel slides
 * down from under it over the messages, which stay in place, showing the
 * title whole and what other modules show of the thread; another click, or
 * what they show there, slides it back up.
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
  const keptFocus = useKeptFocus(anchor);
  const anchorPlace = useAnchorPlace(anchor);
  // Told as it opens, since what it opened from may leave the page while it shows.
  const overAnother = useMemo(() => isOverlayTarget(anchor), [anchor]);
  const { popperRef, popperOptions, overlay, overlayRef } = useOverlayPlacement(anchorPlace);
  // Leaving from the thread closes it, unless it is docked, which stays beside the page.
  const leave = useLeaving(form === "docked" ? () => {} : onClose);
  const threads = place == null ? [] : threadsAt(module, register, place);
  const open = threads.find(({ resolution }) => resolution == null) ?? null;
  // Resolving the thread shown open closes it, as does undoing the message that opened it; a docked one stays, as the dock is a part of the page.
  const shownOpen = useRef<{ place: string | null; id: string } | null>(null);
  useLayoutEffect(() => {
    const before = shownOpen.current;
    shownOpen.current = open == null ? null : { place, id: open.id };
    if (form !== "docked" && before != null && before.place === place && before.id !== open?.id) onClose();
  });
  const onUnit = place != null && module.unitState(place) != null;
  // Collapsed by default: what other modules show of the thread is rendered only once the spec owner expands the row.
  const [expanded, setExpanded] = useState(false);
  const [detailsArea, setDetailsArea] = useState<HTMLElement | null>(null);
  const stillMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  if (place != null && !onUnit && threads.length === 0) return null;
  const expands = open != null;
  const shownExpanded = expands && expanded;
  const toggle = () => setExpanded(!expanded);
  const titleText = title ?? (place == null ? "New thread on the register" : `Thread on ${placeLabel(module, naming, place, threads)}`);
  /** How tall the thread is at most: the overlay as much as it may take of the window, wherever its anchor is, any other form all of it. */
  const height = form === "overlay" ? Math.max(window.innerHeight * OVERLAY_SHARE, Math.min(OVERLAY_HEIGHT, window.innerHeight - 2 * OVERLAY_MARGIN)) : window.innerHeight;
  const body = (
    <LeaveProvider value={leave}>
      <Stack sx={{ minHeight: 0, height: form === "overlay" ? undefined : "100%", maxHeight: "inherit" }}>
        <Stack
          direction="row"
          {...(expands
            ? {
                role: "button",
                tabIndex: 0,
                "aria-expanded": shownExpanded,
                onClick: (event: MouseEvent<HTMLElement>) => {
                  if (!onControl(event)) toggle();
                },
                onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                  event.preventDefault();
                  toggle();
                },
              }
            : {})}
          // A band across the thread's whole width, apart from the messages under it and from what the thread opened over. The buttons stay at its top while a title takes more than one line.
          sx={{
            alignItems: "flex-start",
            gap: 1,
            flexShrink: 0,
            px: 1.5,
            py: 1,
            // Fainter than the messages, so they come first.
            bgcolor: (theme) => theme.alpha(theme.vars.palette.text.primary, 0.04),
            borderBottom: 1,
            borderColor: "divider",
            ...(expands ? { cursor: "pointer", "&:focus-visible": { outline: 2, outlineColor: "primary.main", outlineOffset: -2 } } : {}),
          }}
        >
          {expands && (shownExpanded ? <ExpandMore color="action" sx={{ flexShrink: 0, mt: 0.5 }} /> : <ChevronRight color="action" sx={{ flexShrink: 0, mt: 0.5 }} />)}
          {/* The chip and the buttons float at the top right; a title with no details to expand wraps on under them, across the row's whole width. */}
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Stack direction="row" sx={{ float: "right", alignItems: "center", gap: 0.5, ml: 1 }}>
              {open != null && waitsForSpecOwner(open) && <Chip size="small" color="warning" label="Waits for you" sx={{ flexShrink: 0, mr: 0.5 }} />}
              {open != null && slots.threadActions?.({ threadId: open.id, preview: preview != null })}
              {open != null && <ThreadMenu threadId={open.id} editable={editable} />}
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
            {/* One line in both states, so the messages never move; the details show the title whole, and so does a tooltip while it is cut short. */}
            {expands ? (
              <OneLineTitle text={titleText} />
            ) : (
              <Typography variant="subtitle1" sx={{ fontWeight: 700, py: 0.25 }}>
                {titleText}
              </Typography>
            )}
          </Box>
        </Stack>
        <Box sx={{ position: "relative", mx: 1.5, mb: 1.5, display: "flex", flexDirection: "column", minHeight: 0, flexGrow: 1 }}>
          {open != null && (
            // The details slide down from under the title row as a panel lying over the messages, and back up; rendered only while shown. The area they slide in hides them above its top edge and lets every click through to the messages.
            <Box ref={setDetailsArea} sx={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", zIndex: 2 }}>
              <Slide in={shownExpanded} direction="down" container={detailsArea} timeout={stillMotion ? 0 : DETAILS_SLIDE_MS} mountOnEnter unmountOnExit>
                <Paper
                  elevation={3}
                  sx={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    pointerEvents: "auto",
                    maxHeight: "100%",
                    overflowY: "auto",
                    p: 1.25,
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 1,
                    border: 1,
                    borderColor: "divider",
                    borderRadius: 1.5,
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 600, width: "100%" }}>
                    {titleText}
                  </Typography>
                  <Slot name="thread" props={{ threadId: open.id, preview: preview != null, collapse: () => setExpanded(false) }} />
                </Paper>
              </Slide>
            </Box>
          )}
          <ThreadPanel
            key={place}
            register={register}
            unitId={onUnit ? place : null}
            opensOnRegister={place == null}
            threads={threads}
            height={height}
            editable={editable}
            autoFocus={autoFocus}
            focusMessage={focusMessage}
            onMessageFocused={onMessageFocused}
            onThreadStarted={(threadId) => onShow(threadPlace({ id: threadId, unitId: null }))}
            onClose={onClose}
          />
        </Box>
      </Stack>
    </LeaveProvider>
  );
  // It can take the focus, so that a click on its empty edge, or a button of the thread going away, keeps the focus in the thread, where Escape closes it.
  const closeOnEscape = (content: ReactNode) => (
    <Stack
      ref={keptFocus}
      tabIndex={-1}
      sx={{ minHeight: 0, height: "100%", maxHeight: "inherit", outline: "none" }}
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
    return <Dialog open fullScreen onClose={onClose} slotProps={{ paper: SHOWS_PROJECT }}>{body}</Dialog>;
  }
  if (form === "docked") {
    return (
      <Paper {...SHOWS_PROJECT} square variant="outlined" sx={{ width: 420, flexShrink: 0, borderTop: 0, borderBottom: 0, borderRight: 0, minHeight: 0 }}>
        {closeOnEscape(body)}
      </Paper>
    );
  }
  return (
    <Popper open={anchorPlace != null} anchorEl={anchorPlace} placement="bottom-start" popperRef={popperRef} popperOptions={popperOptions} sx={{ zIndex: (theme) => theme.zIndex.modal }}>
      <ClickAwayListener
        mouseEvent="onMouseDown"
        touchEvent="onTouchStart"
        onClickAway={(event) => {
          if (event.target instanceof Element && event.target.closest(`[${THREAD_BUTTON}]`) != null) return;
          // What opened over the thread since, such as a prompt about what is done in it, comes after it in the page: a click there is not a click away.
          if (event.target instanceof Node && overlay.current != null && (overlay.current.compareDocumentPosition(event.target) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) return;
          onClose();
        }}
      >
        {/* Opened away from its register, its keys are its own: none act on the page behind it. Its title row is cut to its round corners. */}
        <Paper {...SHOWS_PROJECT} ref={overlayRef} elevation={8} {...(onGoTo == null ? {} : { role: "dialog", "aria-label": titleText })} sx={{ width: 480, maxWidth: "calc(100vw - 32px)", maxHeight: height, display: "flex", flexDirection: "column", overflow: "hidden", boxShadow: (theme) => (overAnother ? `${theme.shadows[16]}, ${DIMMED_BEHIND}` : theme.shadows[16]) }}>
          {closeOnEscape(body)}
        </Paper>
      </ClickAwayListener>
    </Popper>
  );
});

export default ThreadView;
