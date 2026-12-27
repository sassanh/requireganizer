"use client";

import { Box, Chip, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import type { ReactNode } from "react";

import { useWorkflowView } from "./context";
import { useAuthorLabel, useThreadWait } from "./slots";
import ThreadOwner from "./ThreadOwner";
import { THREAD_BUTTON, threadsAt } from "./ThreadView";
import WrittenText from "./WrittenText";

/**
 * The open thread at one place of the module the view shows, on one line
 * where it fits: whom it waits for, in the attention colour while that is
 * the spec owner; what it is on, the way there, and, on the register itself,
 * that it keeps the register from being complete; and its last message cut to
 * one line. Shown in its own register, with `onOpenHere`, a thread on the register
 * itself is on "the register", which opens it there; with `hereLabel` too, a
 * thread on anything shows as that label, which opens it there. With
 * `onOpenOwnerHere`, what the thread is on opens the thread right there
 * rather than going to where it is, and its last message has a line of its
 * own. Nothing shows once no thread there is open.
 */
const ThreadRow = observer(function ThreadRow({
  register,
  place,
  who: whoGiven,
  moduleName = null,
  context = null,
  actions = null,
  onOpenHere,
  hereLabel,
  onOpenOwnerHere,
}: {
  register: string;
  /** Where the thread is, as `threadPlace` names it. */
  place: string;
  /** Whom it waits for, in place of what the page's modules say, such as with since when. */
  who?: string;
  /** The module's name, shown with a register's name while the project has modules turned on. */
  moduleName?: string | null;
  /** Shown after what the thread is on, such as its module and register. */
  context?: ReactNode;
  /** Shown at the end of the line, before the last message; its controls act alone. */
  actions?: ReactNode;
  onOpenHere?: (anchor: HTMLElement) => void;
  /** With `onOpenHere`, what the thread shows as, whatever it is on, opening it here rather than going to where it is. */
  hereLabel?: string;
  /** Open the thread at what it is on, the chip naming it, rather than going to where it is. */
  onOpenOwnerHere?: (anchor: HTMLElement) => void;
}) {
  const labelOf = useAuthorLabel();
  const { module } = useWorkflowView();
  const waitOf = useThreadWait();
  const threads = threadsAt(module, register, place);
  const thread = threads.find(({ resolution }) => resolution == null);
  if (thread == null) return null;
  const { forSpecOwner, who } = waitOf(thread);
  const last = thread.messages.at(-1);
  return (
    <Stack
      direction="row"
      data-thread-row={place}
      sx={{
        alignItems: "center",
        columnGap: 1,
        flexWrap: "wrap",
        minWidth: 0,
        pl: 1,
        borderLeft: 3,
        borderColor: forSpecOwner ? "warning.main" : "divider",
      }}
    >
      <Typography variant="caption" sx={{ fontWeight: 700, whiteSpace: "nowrap", color: forSpecOwner ? "warning.main" : "text.secondary" }}>
        {whoGiven ?? who}
      </Typography>
      {onOpenHere != null && (hereLabel != null || thread.unitId == null) ? (
        <Chip size="small" variant="outlined" label={hereLabel ?? "The register"} title={hereLabel} {...{ [THREAD_BUTTON]: true }} onClick={(event) => onOpenHere(event.currentTarget)} sx={{ maxWidth: "min(320px, 100%)" }} />
      ) : (
        <Box component="span" sx={{ display: "inline-flex", minWidth: 0 }} {...(onOpenOwnerHere == null ? {} : { [THREAD_BUTTON]: true })}>
          <ThreadOwner thread={thread} moduleName={moduleName} onOpenHere={onOpenOwnerHere} />
        </Box>
      )}
      {context}
      {thread.unitId == null && module.blocksWhatItIsOn(thread) && (
        <Typography variant="caption" color="warning.main" sx={{ whiteSpace: "nowrap" }}>
          keeps it from being complete
        </Typography>
      )}
      {actions != null && <Box sx={{ ml: "auto" }}>{actions}</Box>}
      {/* The last message is a preview: the thread shows it in full, where its mentions can be opened. */}
      {last != null && (
        <Box sx={{ flex: onOpenOwnerHere == null ? "1 1 200px" : "1 1 100%", minWidth: 0, display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden", pointerEvents: "none", color: "text.secondary", "& p": { m: 0 } }}>
          <WrittenText text={`${labelOf(last)}: ${last.text}`} namesFiles />
        </Box>
      )}
    </Stack>
  );
});

export default ThreadRow;
