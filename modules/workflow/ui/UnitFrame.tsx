"use client";

import { Check, Comment, MoreHoriz, Schedule } from "@mui/icons-material";
import { Box, Button, Chip, IconButton, Menu, Paper, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useCallback, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { signShortcut, threadShortcut } from "actions/actions";

import { signerLabel, type SignatureRecord } from "../records";
import { NOT_APPROVED_REASON_LABELS, type NotApprovedReason } from "../units";
import { useWorkflowView } from "./context";
import { FRAME_PLACEHOLDER_HEIGHT, useFrameContentShown } from "./frameSchedule";
import { SIGNATURE_STATE_CHIP_VARIANT, SIGNATURE_STATE_EDGE, SIGNATURE_STATE_PALETTE, signatureStateOf } from "./signatureState";
import { Slot, useAgentLabel, useCanSign, useWaitsForSpecOwner, useWorkflowSlots } from "./slots";
import { THREAD_BUTTON } from "./ThreadView";

/** When a unit was added and who signed it when, as the clock in its frame's corner shows them on hover. */
export interface UnitTimes {
  /** When it was added; null when not known, or for a unit that keeps no such time. */
  addedAt: string | null;
  /** Its signature now, or the last one it had where that no longer counts; null when never signed. */
  signature: SignatureRecord | null;
  /** Whether that signature still counts. */
  counts: boolean;
}

/**
 * A quiet clock at the end of a unit's top row, showing on hover or focus
 * when it was added and who signed it when; nothing when neither is known.
 * Where the unit has a history, clicking the clock opens it.
 */
function TimesClock({ times, onOpenHistory }: { times: UnitTimes; onOpenHistory?: () => void }) {
  const agentLabel = useAgentLabel();
  const { addedAt, signature, counts } = times;
  if (addedAt == null && signature == null) return null;
  const lines = [
    addedAt == null ? null : `Added on ${new Date(addedAt).toLocaleString()}`,
    signature == null
      ? null
      : `${counts ? "Signed" : "Last signed"} by ${signerLabel(signature.signer)}${signature.set == null ? "" : ` in a set “${agentLabel(signature.set.agentId)}” proposed`}${signature.at == null ? "" : ` on ${new Date(signature.at).toLocaleString()}`}`,
    signature == null || counts ? null : "It no longer counts: what it covered has changed.",
  ].filter((line) => line != null);
  return (
    <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{lines.join("\n")}</Box>} describeChild>
      {onOpenHistory == null ? (
        <Box component="span" tabIndex={0} aria-label="Times" sx={{ display: "inline-flex", color: "text.disabled", outline: "none", "&:hover, &:focus-visible": { color: "text.secondary" } }}>
          <Schedule fontSize="small" />
        </Box>
      ) : (
        <Box
          component="button"
          type="button"
          aria-label="Times, opens the history"
          onClick={onOpenHistory}
          sx={{ display: "inline-flex", p: 0, border: 0, background: "none", font: "inherit", cursor: "pointer", color: "text.disabled", outline: "none", "&:hover, &:focus-visible": { color: "text.secondary" } }}
        >
          <Schedule fontSize="small" />
        </Box>
      )}
    </Tooltip>
  );
}

/**
 * A unit's More menu: the entries `menu` gives, then those another module
 * adds, behind one small button; nothing when there are none.
 */
const UnitMenu = observer(function UnitMenu({ unitId, preview, menu }: { unitId: string; preview: boolean; menu?: (close: () => void) => ReactNode[] }) {
  const { module } = useWorkflowView();
  const slots = useWorkflowSlots();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const entries = [...(menu?.(close) ?? []), ...(slots.unitMenu?.({ module, unitId, preview, close }) ?? [])].filter((entry) => entry != null && entry !== false);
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

/**
 * The frame every unit of a register shows in: its approval and every reason
 * it is not approved, its signature, and the sign and thread actions,
 * reachable from the keyboard while the frame has focus. The thread opens
 * outside the frame, so new messages never change the frame's height.
 * A reason with a note shows it on hover and on keyboard focus. The frame's
 * left edge is green once it is approved, orange while it is signable, and a
 * neutral grey while it is neither, such as in a closed stage, in a preview,
 * or while it waits on something else. A reason a signature would settle
 * shows orange; every other reason stays neutral. In a preview, the frame
 * says what bringing its state back would do to the unit, and offers no
 * signing. In a register of many units the frame is there from the start, to
 * focus and to scroll to, and shows its content when the register's schedule
 * says so.
 */
const UnitFrame = observer(function UnitFrame({
  unitId,
  title,
  labels,
  approved,
  reasons,
  reasonNotes = {},
  signLabel = "Sign",
  opensThreads,
  onOpenThread,
  onSign,
  actions,
  menu,
  times,
  onOpenHistory,
  children,
}: {
  unitId: string;
  title: ReactNode;
  /** Chips about the unit itself, such as its priority, shown before its approval. */
  labels?: ReactNode;
  approved: boolean;
  reasons: readonly NotApprovedReason[];
  reasonNotes?: Partial<Record<NotApprovedReason, ReactNode>>;
  signLabel?: string;
  /** Whether a thread can be opened on the unit now. */
  opensThreads: boolean;
  /** Opens the unit's threads beside the given element. */
  onOpenThread: (anchor: HTMLElement) => void;
  onSign: () => void;
  actions?: ReactNode;
  /** The entries of the unit's More menu, each calling `close` once chosen; another module may add its own after them. */
  menu?: (close: () => void) => ReactNode[];
  /** When it was added and signed, behind the clock at the end of its top row. */
  times?: UnitTimes;
  /** Opens the unit's history; given, clicking the clock calls it. */
  onOpenHistory?: () => void;
  children: ReactNode;
}) {
  const { module, preview } = useWorkflowView();
  const slots = useWorkflowSlots();
  const frame = useRef<HTMLDivElement>(null);
  const contentShown = useFrameContentShown(unitId, frame);
  const mark = preview?.of(unitId) ?? null;
  const signable = useCanSign()(unitId);
  const state = signatureStateOf(approved, signable);
  /** The reasons a signature would settle, so their chips show orange while the others stay neutral. */
  const settles = new Set(signable ? module.signatureSettles(unitId) : []);
  const threads = [...module.threadsOf(unitId), ...(slots.resolvedThreads?.(unitId) ?? [])];
  const open = threads.find(({ resolution }) => resolution == null);
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const waitsForYou = open != null && waitsForSpecOwner(open);
  /** The thread button is orange while the open thread waits for you, neutral while it waits for someone else, and a normal action once no thread is open. */
  const threadVariant = open == null ? "text" : waitsForYou ? "contained" : "outlined";
  const threadColor = open == null ? "primary" : waitsForYou ? "warning" : "inherit";
  const threadTitle = open == null ? "" : waitsForYou ? "Waits for you" : "Open thread";
  const threadLabel = threads.length > 0 ? "Thread" : "New thread";
  return (
    <Paper
      ref={frame}
      variant="outlined"
      tabIndex={0}
      data-unit-card={unitId}
      sx={{
        p: 1.5,
        borderLeft: 4,
        borderLeftColor: SIGNATURE_STATE_EDGE[state],
        outline: "none",
        "&:focus-visible, &:focus-within": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` },
        minHeight: contentShown ? undefined : FRAME_PLACEHOLDER_HEIGHT,
      }}
    >
      {contentShown && (
      <>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>{title}</Box>
        {mark?.change === "add" && <Chip size="small" color="success" variant="outlined" label="Would be added" />}
        {mark?.change === "change" && (
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label={`Would change: ${[
              mark.content ? "text" : null,
              mark.signature ? "signature" : null,
              mark.threads ? "threads" : null,
              mark.place == null ? null : `place, ${mark.place.now} now`,
            ]
              .filter((part) => part != null)
              .join(", ")}`}
          />
        )}
        {labels}
        {approved ? (
          <Chip size="small" color="success" icon={<Check />} label="Approved" />
        ) : (
          reasons.map((reason) => {
            const reasonState = settles.has(reason) ? "signable" : "not-signable";
            const chip = <Chip key={reason} size="small" variant={SIGNATURE_STATE_CHIP_VARIANT[reasonState]} color={SIGNATURE_STATE_PALETTE[reasonState]} label={NOT_APPROVED_REASON_LABELS[reason]} tabIndex={reasonNotes[reason] == null ? undefined : 0} />;
            return reasonNotes[reason] == null ? chip : <Tooltip key={reason} title={reasonNotes[reason]} describeChild>{chip}</Tooltip>;
          })
        )}
        {times != null && <TimesClock times={times} onOpenHistory={onOpenHistory} />}
      </Stack>
      <Box sx={{ mt: 1 }}>{children}</Box>
      <Slot name="unitNotes" props={{ unitId, preview: preview != null }} />
      {/* The actions keep a line of their own, right-aligned just under the content, so the text keeps the full width. */}
      <Stack data-unit-actions direction="row" sx={{ alignItems: "center", gap: 0.5, justifyContent: "flex-end", mt: 0.5 }}>
        {actions}
        <Slot name="unit" props={{ unitId, preview: preview != null }} />
        <UnitMenu unitId={unitId} preview={preview != null} menu={menu} />
        {((opensThreads && slots.unitClosed?.(unitId) == null) || threads.length > 0) && (
          <ActionTooltip name={threadTitle === "" ? threadLabel : threadTitle} shortcut={threadShortcut}>
            <Button
              {...{ [THREAD_BUTTON]: true }}
              size="small"
              variant={threadVariant}
              color={threadColor}
              startIcon={<Comment />}
              onClick={(event) => onOpenThread(event.currentTarget.closest<HTMLElement>("[data-unit-actions]") ?? event.currentTarget)}
            >
              {threadLabel}
            </Button>
          </ActionTooltip>
        )}
        {signable && (
          <ActionTooltip name={signLabel} shortcut={signShortcut}>
            <Button size="small" variant="contained" startIcon={<Check />} onClick={onSign}>
              {signLabel}
            </Button>
          </ActionTooltip>
        )}
      </Stack>
      </>
      )}
    </Paper>
  );
});

export default UnitFrame;
