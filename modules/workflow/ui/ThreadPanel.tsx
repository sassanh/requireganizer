"use client";

import { DoneAll, Send } from "@mui/icons-material";
import { Button, Divider, IconButton, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useEffect, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { resolveShortcut } from "actions/actions";
import { SEND_SHORTCUT_SPEC } from "actions/shortcutText";
import { autoScrollBehavior } from "lib/scroll";

import type { Thread } from "../threads";
import { threadPlace } from "../units";
import { type MessagePlace, messageAttributes, messageElement, perform, useWorkflowView } from "./context";
import { useMentionName } from "./ItemChip";
import MentionField, { type MessageDraft, messageText } from "./MentionField";
import { Slot, useAuthorLabel, useWaitsForSpecOwner, useWorkflowSlots } from "./slots";
import WrittenText from "./WrittenText";

/** A thread's messages, each one focusable, so the page can return to the one an item was opened from, each with what other modules show under it. */
function Messages({ thread, preview }: { thread: Thread; preview: boolean }) {
  const labelOf = useAuthorLabel();
  return (
    <Stack spacing={1} divider={<Divider flexItem />} sx={{ opacity: thread.resolution == null ? 1 : 0.6 }}>
      {thread.messages.map((message, index) => (
        <Stack
          key={index}
          spacing={0.25}
          tabIndex={-1}
          {...messageAttributes({ id: thread.id, unitId: threadPlace(thread) }, index)}
          sx={{ borderRadius: 1, outline: "none", "&:focus": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` } }}
        >
          <Typography variant="caption" color="text.secondary">
            {labelOf(message)}{message.at == null ? "" : ` · ${new Date(message.at).toLocaleString()}`}
            {message.withChanges ? " · with changes" : ""}
          </Typography>
          <WrittenText text={message.text} />
          <Slot name="message" props={{ threadId: thread.id, messageId: message.id, preview }} />
        </Stack>
      ))}
    </Stack>
  );
}

/** Unsent messages by unit or thread, kept while the page is open so closing a thread by accident loses nothing. */
const drafts = new Map<string, MessageDraft | null>();

/**
 * The threads on one unit, or one thread on a register itself: the resolved
 * ones to read, the open one to reply in and resolve, and the box that
 * opens a thread with a message, on the unit, or with `opensOnRegister` on the
 * register itself in a thread of its own.
 */
const ThreadPanel = observer(function ThreadPanel({
  register,
  unitId,
  opensOnRegister = false,
  threads,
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
  const nameOf = useMentionName();
  const open = threads.find(({ resolution }) => resolution == null) ?? null;
  const resolved = threads.filter(({ resolution }) => resolution != null);
  const slots = useWorkflowSlots();
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const draftKey = unitId ?? open?.id ?? (opensOnRegister ? `register:${register}` : "");
  const [draft, setDraftState] = useState(() => drafts.get(draftKey) ?? null);
  const setDraft = (value: MessageDraft | null) => {
    drafts.set(draftKey, value);
    setDraftState(value);
  };
  const [showResolved, setShowResolved] = useState(false);
  const sendLabel = "Send";
  /** Why the open thread takes no message now: as another module says of it, or as the thread rules or the stage rule say of its register; null while it takes them. */
  const closed = open == null ? null : (slots.threadClosed?.(open.id) ?? module.threadClosed(open.id, register, "thread replies"));
  /** Whether a message can be written here: in the open thread while it takes messages, or opening one. */
  const writes = editable && closed == null && (unitId != null || open != null || opensOnRegister);

  // Each marked mention is sent by its item's code now, which the store checks against its id.
  const send = async (): Promise<string | null> => {
    const message = messageText(draft, nameOf).trim();
    if (message.length === 0) return null;
    let threadId: string | null = null;
    const sent = await perform(async () => {
      if (unitId != null) {
        threadId = (await module.messageUnit(unitId, message)) as string;
      } else if (open != null) {
        await module.replyAsSpecOwner(open.id, message);
        threadId = open.id;
      } else {
        const started = (await module.openRegisterThread(register, message)) as string;
        threadId = started;
        onThreadStarted?.(started);
      }
    }, "The message could not be sent.");
    if (!sent) return null;
    setDraft(null);
    return threadId;
  };

  const resolve = async () => {
    if (open == null || !editable) return;
    await perform(() => module.resolveThread(open.id), "The thread could not be resolved.");
  };

  // The latest message shows first: the history opens at its end, then follows new messages there smoothly.
  const history = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const messageCount = threads.reduce((count, thread) => count + thread.messages.length, 0);
  useEffect(() => {
    const element = history.current;
    if (element == null) return;
    element.scrollTo({ top: element.scrollHeight, behavior: opened.current ? autoScrollBehavior() : "auto" });
    opened.current = true;
  }, [messageCount]);

  // A message to return to shows, among the resolved threads too, and takes the focus.
  const messageToFocus = focusMessage != null && threads.some(({ id }) => id === focusMessage.threadId) ? focusMessage : null;
  const focusInResolved = messageToFocus != null && resolved.some(({ id }) => id === messageToFocus.threadId);
  const resolvedShown = showResolved || focusInResolved;
  useEffect(() => {
    if (messageToFocus == null) return;
    if (focusInResolved) setShowResolved(true);
    const element = history.current == null ? null : messageElement(history.current, messageToFocus);
    element?.focus();
    onMessageFocused?.();
  }, [messageToFocus, focusInResolved, onMessageFocused]);

  return (
    <Stack
      spacing={1.5}
      sx={{ minHeight: 0, flexGrow: 1 }}
      // The send and resolve shortcuts work from anywhere in the panel, the message field included.
      onKeyDown={(event) => {
        if (event.key !== SEND_SHORTCUT_SPEC.key || (!event.metaKey && !event.ctrlKey)) return;
        event.preventDefault();
        if (event.shiftKey) void resolve();
        else if (!writes) return;
        else if (slots.send != null) void slots.send.submit({ register, unitId, threadId: open?.id ?? null, send });
        else void send();
      }}
    >
      {open != null && (
        <Typography
          variant="overline"
          color={waitsForSpecOwner(open) ? "warning.main" : "text.secondary"}
          sx={{ alignSelf: "flex-start", flexShrink: 0, px: 1, borderRadius: 1 }}
        >
          {waitsForSpecOwner(open) ? "Open thread · waits for you" : "Open thread"}
        </Typography>
      )}
      {open != null && <Slot name="thread" props={{ threadId: open.id, preview: preview != null }} />}
      <Stack ref={history} spacing={1.5} sx={{ minHeight: 0, flexShrink: 1, overflowY: "auto" }}>
        {resolved.length > 0 && (
          <Button size="small" sx={{ alignSelf: "flex-start" }} onClick={() => setShowResolved(!resolvedShown)}>
            {resolvedShown ? "Hide" : "Show"} {resolved.length} resolved {resolved.length === 1 ? "thread" : "threads"}
          </Button>
        )}
        {resolvedShown && resolved.map((thread) => <Messages key={thread.id} thread={thread} preview={preview != null} />)}
        {open != null && <Messages thread={open} preview={preview != null} />}
      </Stack>
      {(writes || (editable && open != null)) && (
        <Stack spacing={1} sx={{ flexShrink: 0, pt: 1 }}>
          {writes && (
            <MentionField
              autoFocus={autoFocus}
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
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, justifyContent: "flex-end" }}>
            {open != null && (
              <ActionTooltip name="Resolve" shortcut={resolveShortcut}>
                <IconButton size="small" color="success" aria-label="Resolve" onClick={() => void resolve()}>
                  <DoneAll fontSize="small" />
                </IconButton>
              </ActionTooltip>
            )}
            {!writes ? null : slots.send != null ? (
              slots.send.render({ label: sendLabel, disabled: messageText(draft, nameOf).trim().length === 0, register, unitId, threadId: open?.id ?? null, send })
            ) : (
              <ActionTooltip name={sendLabel} shortcut={SEND_SHORTCUT_SPEC}>
                <span>
                  <IconButton size="small" color="primary" aria-label={sendLabel} disabled={messageText(draft, nameOf).trim().length === 0} onClick={() => void send()}>
                    <Send fontSize="small" />
                  </IconButton>
                </span>
              </ActionTooltip>
            )}
          </Stack>
        </Stack>
      )}
      {preview == null && open != null && closed != null && (
        <Typography variant="caption" color="text.secondary">
          {closed}
        </Typography>
      )}
    </Stack>
  );
});

export default ThreadPanel;
