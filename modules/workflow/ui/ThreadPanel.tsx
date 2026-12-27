"use client";

import { Send } from "@mui/icons-material";
import { Box, Button, Chip, IconButton, Link, Stack, Tooltip, Typography } from "@mui/material";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { resolveShortcut } from "actions/actions";
import { SEND_SHORTCUT_SPEC } from "actions/shortcutText";
import { isEditableTarget } from "hooks/shortcuts";
import { howLongAgo } from "lib/elapsed";
import { giveFocus } from "lib/giveFocus";

import { inListOrder, type Thread, type ThreadMessage, withFileNames } from "../threads";
import { threadPlace } from "../units";
import { MESSAGE_ATTRIBUTE, type MessagePlace, messageAttributes, messageElement, perform, useNamingModule, useWorkflowView } from "./context";
import { keepPlace, type KeptPlace } from "./keptPlace";
import { useLeave } from "./leaving";
import MentionField, { draftOf, type MessageDraft, messageText } from "./MentionField";
import { NearView, readyToGoTo, useShownNearView } from "./nearView";
import { resolveThread } from "./resolving";
import { Slot, useAuthorLabel, useWorkflowSlots } from "./slots";
import { provideThreadWriter } from "./threadWriting";
import WrittenText from "./WrittenText";

/** How many lines of a message show before the rest folds away behind "Show more". */
const FOLDED_LINES = 8;
const FOLDED_SX = { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: FOLDED_LINES, overflow: "hidden" } as const;
/** No message is shorter than this with the space after it, so a thread never shows more messages at once than its height holds of these. */
const SHORTEST_MESSAGE_HEIGHT = 64;

/** A message's text, folded after `FOLDED_LINES` lines while it runs longer, with a way to show all of it; `onFold` is told before it folds or unfolds. */
function FoldedText({ text, onFold }: { text: string; onFold: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const [unfolded, setUnfolded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = body.current;
    if (element != null && !unfolded) setOverflows(element.scrollHeight > element.clientHeight + 1);
  }, [text, unfolded]);
  return (
    <Box>
      <Box
        ref={body}
        sx={unfolded ? undefined : FOLDED_SX}
      >
        <WrittenText text={text} />
      </Box>
      {(overflows || unfolded) && (
        <Link
          component="button"
          variant="caption"
          underline="hover"
          onClick={() => {
            onFold();
            setUnfolded(!unfolded);
          }}
        >
          {unfolded ? "Show less" : "Show more"}
        </Link>
      )}
    </Box>
  );
}

/** A message's text as plain words, each mentioned item and file by its name, folded as the text is: what stands for the text, and for the browser's find, until the text shows. */
const PlainText = observer(function PlainText({ text }: { text: string }) {
  const naming = useNamingModule();
  return (
    <Typography component="div" variant="body2" sx={{ ...FOLDED_SX, whiteSpace: "pre-wrap" }}>
      {withFileNames(naming.readableText(text))}
    </Typography>
  );
});

/**
 * One message of a thread, focusable, so the page can return to the one an
 * item was opened from: the spec owner's set apart from the agents', with its
 * author and how long ago it was written, its text or what another module
 * shows in its place, and what other modules show under it. The text shows as
 * plain words, and nothing of other modules with it, until the message comes
 * near the part of the thread on screen or takes the focus, but for one that
 * `startsShown`.
 */
const Message = observer(function Message({ thread, message, index, preview, nearView, startsShown }: { thread: Thread; message: ThreadMessage; index: number; preview: boolean; nearView: NearView; startsShown: boolean }) {
  const labelOf = useAuthorLabel();
  const slots = useWorkflowSlots();
  const mine = message.author.kind === "person";
  const props = { threadId: thread.id, messageId: message.id, preview };
  const row = useRef<HTMLDivElement>(null);
  const shown = useShownNearView(nearView, row, startsShown);
  return (
    <Stack
      ref={row}
      spacing={0.5}
      // Until its text shows, with what in it takes the focus, the message takes it itself, so the keyboard passes none of them over.
      tabIndex={shown ? -1 : 0}
      onFocus={(event) => nearView.showFocused(event.currentTarget)}
      {...messageAttributes({ id: thread.id, unitId: threadPlace(thread) }, index)}
      sx={{
        px: 1.5,
        py: 1,
        borderRadius: 1.5,
        ...(mine ? { ml: 4 } : { mr: 4 }),
        bgcolor: (theme) => (mine ? theme.alpha(theme.vars.palette.primary.main, 0.1) : theme.vars.palette.action.hover),
        outline: "none",
        "&:focus": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` },
      }}
    >
      <Stack direction="row" sx={{ alignItems: "baseline", gap: 1 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
          {labelOf(message)}
        </Typography>
        {message.at != null && (
          <Tooltip title={new Date(message.at).toLocaleString()}>
            <Typography variant="caption" color="text.secondary">
              {howLongAgo(message.at)}
            </Typography>
          </Tooltip>
        )}
        {message.withChanges && <Chip size="small" variant="outlined" label="With changes" sx={{ height: 20, ml: "auto" }} />}
      </Stack>
      {shown ? (slots.messageBody?.(props) ?? <FoldedText text={message.text} onFold={() => nearView.keepView()} />) : <PlainText text={message.text} />}
      {shown && <Slot name="message" props={props} />}
    </Stack>
  );
});

/**
 * A thread's messages. A letter typed in the reply redraws none of them. As
 * many as can be in view at once, in the `height` a thread takes at most, are
 * there from the start: the last of an open thread, which opens at its end,
 * and the first of a resolved one. The others come right after the thread
 * shows, giving way to what the spec owner does meanwhile, so that a long
 * thread opens as fast as a short one.
 */
const Messages = observer(function Messages({ thread, preview, nearView, height }: { thread: Thread; preview: boolean; nearView: NearView; height: number }) {
  const inView = Math.ceil(height / SHORTEST_MESSAGE_HEIGHT);
  const startsShown = (index: number) => (thread.resolution == null ? index >= thread.messages.length - inView : index < inView);
  const [whole, setWhole] = useState(thread.messages.length <= inView);
  useEffect(() => {
    if (whole) return;
    startTransition(() => setWhole(true));
    return nearView.holdBack(() => setWhole(true));
  }, [whole, nearView]);
  return (
    <Stack spacing={1} sx={{ opacity: thread.resolution == null ? 1 : 0.6 }}>
      {thread.messages.map((message, index) =>
        whole || startsShown(index) ? <Message key={index} thread={thread} message={message} index={index} preview={preview} nearView={nearView} startsShown={startsShown(index)} /> : null,
      )}
    </Stack>
  );
});

/** A message of a thread shown in `root`, ready to go to, with how the page is to scroll there; null when it doesn't show there. */
export function messageToGoTo(root: ParentNode, place: MessagePlace): Promise<{ element: HTMLElement; behavior: ScrollBehavior } | null> {
  return readyToGoTo(root.querySelector(`[${MESSAGE_ATTRIBUTE}]`), () => messageElement(root, place));
}

/** Unsent messages by unit, one that is gone too, or by thread for one on the register, kept while the page is open so closing a thread by accident loses nothing. */
const drafts = observable.map<string, MessageDraft | null>({}, { deep: false });

/** The units and threads whose message is being sent, which may wait for its attachments: it stays in its box, as it is, until it is sent. */
const beingSent = observable.set<string>();

/**
 * The threads on one unit, or one thread on a register itself: the resolved
 * ones to read, the open one to reply in, and the box that opens a thread
 * with a message, on the unit, or with `opensOnRegister` on the register
 * itself in a thread of its own. Beside the open one's send button is the
 * spec owner's next step in it, always in view: what another module gives,
 * or resolving it once none has anything left in it.
 */
const ThreadPanel = observer(function ThreadPanel({
  register,
  unitId,
  opensOnRegister = false,
  threads,
  height = window.innerHeight,
  editable,
  autoFocus = false,
  focusMessage = null,
  onMessageFocused,
  onThreadStarted,
  onClose,
}: {
  register: string;
  /** The unit, or null for a thread on the register itself, or when the unit is gone and only its threads remain. */
  unitId: string | null;
  /** With no thread open, the box opens a thread on the register itself. */
  opensOnRegister?: boolean;
  threads: readonly Thread[];
  /** How tall the thread is at most, in pixels; by default as the window. */
  height?: number;
  editable: boolean;
  autoFocus?: boolean;
  /** A message to show and focus, if it is in these threads, such as the one an item was opened from. */
  focusMessage?: MessagePlace | null;
  onMessageFocused?: () => void;
  /** A thread on the register was opened with the message sent. */
  onThreadStarted?: (threadId: string) => void;
  onClose?: () => void;
}) {
  const { module, preview } = useWorkflowView();
  const slots = useWorkflowSlots();
  const leave = useLeave();
  const open = threads.find(({ resolution }) => resolution == null) ?? null;
  // The unit's own resolved threads and those another module shows with them, in the order threads are listed.
  const resolved = inListOrder([...threads.filter(({ resolution }) => resolution != null), ...(unitId == null ? [] : (slots.resolvedThreads?.(unitId) ?? []))], (thread) => thread);
  const draftKey = unitId ?? open?.unitId ?? open?.id ?? (opensOnRegister ? `register:${register}` : "");
  const draft = drafts.get(draftKey) ?? null;
  const setDraft = (value: MessageDraft | null) => runInAction(() => drafts.set(draftKey, value));
  const sending = beingSent.has(draftKey);
  const [showResolved, setShowResolved] = useState(false);
  const sendLabel = "Send";
  /** Whether a message here opens a thread: none is open, and the box is on a unit or opens one on the register. */
  const opensThread = open == null && (unitId != null || opensOnRegister);
  /** Why no message can be written here now: in the open thread, as another module says of it, else as its register is closed to it; opening one, as another module says of the unit, else as the register is closed to new threads; null while one can. */
  const closed =
    open != null
      ? (slots.threadClosed?.(open.id) ?? module.threadClosed(open.id, register, "thread replies"))
      : opensThread
        ? ((unitId == null ? null : slots.unitClosed?.(unitId)) ?? module.threadClosed(null, register, "new threads"))
        : null;
  /** Whether a message can be written here: in the open thread while it takes messages, or opening one. */
  const writes = editable && closed == null && (open != null || opensThread);

  const sendable = !sending && messageText(draft).trim().length > 0;
  /** The whole thread, where a file can be dropped into the message being written. */
  const panel = useRef<HTMLDivElement>(null);

  const send = async (): Promise<string | null> => {
    const message = messageText(draft).trim();
    if (message.length === 0 || beingSent.has(draftKey)) return null;
    let threadId: string | null = null;
    runInAction(() => beingSent.add(draftKey));
    const sent = await perform(async () => {
      if (unitId != null) {
        threadId = (await module.messageUnit(unitId, message)) as string;
      } else if (open != null) {
        await module.replyAsSpecOwner(open.id, message);
        threadId = open.id;
      } else {
        const started = (await module.openRegisterThread(register, message)) as string;
        threadId = started;
        // The spec owner may have closed the box while the message waited for its attachments.
        if (panel.current != null) onThreadStarted?.(started);
      }
    }, "The message could not be sent.");
    runInAction(() => {
      beingSent.delete(draftKey);
      if (sent) drafts.set(draftKey, null);
    });
    return sent ? threadId : null;
  };

  // Text another module writes into the box goes below what is typed, and the choice of whom to send it to opens once the box shows it.
  const [sendAsked, setSendAsked] = useState(false);
  const openId = open?.id ?? null;
  const writeBelow = useRef<(text: string, openPicker: boolean) => void>(() => {});
  writeBelow.current = (text, openPicker) => {
    const typed = drafts.get(draftKey) ?? null;
    const kept = messageText(typed).trim().length === 0 ? [] : [...(typed?.content ?? []), { type: "paragraph" }];
    setDraft({ type: "doc", content: [...kept, ...(draftOf(text, { inItemText: false }).content ?? [])] });
    if (openPicker) setSendAsked(true);
  };
  useEffect(() => (openId == null || !writes || sending ? undefined : provideThreadWriter(openId, (text, openPicker) => writeBelow.current(text, openPicker))), [openId, writes, sending]);
  const askSend = useRef(() => {});
  askSend.current = () => {
    if (openId != null && slots.send != null) void slots.send.submit({ register, unitId, threadId: openId, send });
  };
  // Run after the send button took the new text, as a child's effects run first.
  useEffect(() => {
    if (!sendAsked) return;
    setSendAsked(false);
    askSend.current();
  }, [sendAsked]);

  const resolve = async () => {
    if (open != null && editable) await resolveThread(module, open.id);
  };

  const history = useRef<HTMLDivElement>(null);
  const written = useRef<HTMLDivElement>(null);
  const [nearView] = useState(() => new NearView());
  const place = useRef<KeptPlace | null>(null);
  useEffect(() => {
    if (history.current == null || written.current == null) return;
    // The one button that comes before every message shows and hides the resolved threads under it, so, in view, it stays in place, not the messages after them.
    const kept = keepPlace(history.current, written.current, `button, [${MESSAGE_ATTRIBUTE}]`);
    place.current = kept;
    nearView.start(history.current, kept);
    return () => {
      kept.stop();
      place.current = null;
      nearView.stop();
    };
  }, [nearView]);
  // The latest message shows first: an open thread opens at its end, then goes to each new message there smoothly.
  const opened = useRef(false);
  const messageCount = open?.messages.length ?? 0;
  useEffect(() => {
    if (messageCount === 0) return;
    const last = written.current?.lastElementChild?.lastElementChild ?? null;
    place.current?.toEnd(opened.current && last != null ? nearView.scrollBehaviorTo(last) : "auto");
    opened.current = true;
  }, [messageCount, nearView]);

  // A message to return to shows, among the resolved threads too, and takes the focus.
  const messageToFocus = focusMessage != null && threads.some(({ id }) => id === focusMessage.threadId) ? focusMessage : null;
  const focusInResolved = messageToFocus != null && resolved.some(({ id }) => id === messageToFocus.threadId);
  const resolvedShown = showResolved || focusInResolved;
  useEffect(() => {
    if (messageToFocus == null) return;
    if (focusInResolved) setShowResolved(true);
    if (history.current != null) void messageToGoTo(history.current, messageToFocus).then((message) => giveFocus(message?.element));
    onMessageFocused?.();
  }, [messageToFocus, focusInResolved, onMessageFocused]);

  return (
    <Stack
      ref={panel}
      spacing={1.5}
      sx={{ minHeight: 0, flexGrow: 1 }}
      // The send and resolve shortcuts work from anywhere in the panel, the message field included.
      onKeyDown={(event) => {
        if (open != null && !isEditableTarget(event.target) && slots.threadKey?.(open.id, event.nativeEvent, leave) === true) {
          event.preventDefault();
          return;
        }
        if (event.key !== SEND_SHORTCUT_SPEC.key || (!event.metaKey && !event.ctrlKey)) return;
        event.preventDefault();
        if (event.shiftKey) void resolve();
        else if (!writes) return;
        else if (slots.send != null) void slots.send.submit({ register, unitId, threadId: open?.id ?? null, send });
        else void send();
      }}
    >
      {/* The space above the first message scrolls with it, so the messages go right under the title row. */}
      <Box ref={history} sx={{ minHeight: 0, flexShrink: 1, overflowY: "auto", overflowAnchor: "none" }}>
        <Stack ref={written} spacing={1.5} sx={{ pt: 1.5 }}>
          {resolved.length > 0 && (
            <Button
              size="small"
              sx={{ alignSelf: "flex-start" }}
              onClick={() => {
                nearView.keepView();
                setShowResolved(!resolvedShown);
              }}
            >
              {resolvedShown ? "Hide" : "Show"} {resolved.length} resolved {resolved.length === 1 ? "thread" : "threads"}
            </Button>
          )}
          {resolvedShown && resolved.map((thread) => <Messages key={thread.id} thread={thread} preview={preview != null} nearView={nearView} height={height} />)}
          {open != null && <Messages thread={open} preview={preview != null} nearView={nearView} height={height} />}
        </Stack>
      </Box>
      {(writes || (editable && open != null)) && (
        <Stack spacing={1} sx={{ flexShrink: 0, pt: 1 }}>
          {writes && (
            <MentionField
              autoFocus={autoFocus}
              // A long draft scrolls inside the field, so the messages above keep most of the thread.
              maxHeight="30vh"
              dropArea={panel}
              fixed={sending}
              label={open != null ? "Reply" : "Message"}
              value={draft}
              onChange={setDraft}
              onKeyDown={(event) => {
                if (event.key === "Escape" && onClose != null) {
                  event.stopPropagation();
                  onClose();
                }
              }}
            />
          )}
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, justifyContent: "flex-end", flexWrap: "wrap" }}>
            {open != null && (
              <Box sx={{ mr: "auto" }}>
                {slots.threadNext?.({ threadId: open.id, preview: preview != null })}
                {slots.threadUnfinished?.(open.id) !== true && (
                  <ActionTooltip name="Resolve" shortcut={resolveShortcut}>
                    <Button size="small" variant="contained" color="success" onClick={() => void resolve()}>
                      Resolve
                    </Button>
                  </ActionTooltip>
                )}
              </Box>
            )}
            {open != null && slots.sendActions?.({ threadId: open.id, preview: preview != null })}
            {!writes ? null : slots.send != null ? (
              slots.send.render({ label: sendLabel, disabled: !sendable, register, unitId, threadId: open?.id ?? null, send })
            ) : (
              <ActionTooltip name={sendLabel} shortcut={SEND_SHORTCUT_SPEC}>
                <span>
                  <IconButton size="small" color="primary" aria-label={sendLabel} disabled={!sendable} onClick={() => void send()}>
                    <Send fontSize="small" />
                  </IconButton>
                </span>
              </ActionTooltip>
            )}
          </Stack>
        </Stack>
      )}
      {preview == null && closed != null && (
        <Typography variant="caption" color="text.secondary">
          {closed}
        </Typography>
      )}
    </Stack>
  );
});

export default ThreadPanel;
