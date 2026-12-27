"use client";

import { Box, ButtonBase, Popover, type SxProps, type Theme } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { useCascades } from "cascades/ui";
import { SHOWS_PROJECT } from "hooks/shortcuts";
import { ItemPreviewProvider, LeaveProvider, useKeptFocus, useLeaving, useWaitsForSpecOwner } from "workflow/ui";

import { threadCountPlaces } from "../threadCounts";
import { useDelegation } from "./context";
import { GroupedThreads, type ListedThread, ListedThreads, type ThreadGroup, useAgentThreadGroups, useScopeOpenThreads } from "./ThreadList";

/** The counts a thread badge shows in full: how many wait for the spec owner and how many are open, each only where it shows. */
export function countText(waiting: number, open: number): string {
  return [...(waiting > 0 ? [`${waiting} wait`] : []), ...(open > waiting ? [`${open} open`] : [])].join(" · ");
}

/**
 * On the element a thread badge is in, such as the badge itself or a button
 * it marks: hovering over it or giving it the focus shows the badge's
 * counts in full, its words sliding in and out.
 */
export const COUNTS_EXPAND: SxProps<Theme> = {
  "&:hover .counts-word, &:focus-visible .counts-word": { maxWidth: "4em", opacity: 1 },
};

/**
 * A thread badge as it shows, one joined shape: on the left, in the
 * attention colour, how many threads wait for the spec owner; on the right,
 * in grey, how many are open, those waiting included. A half with nothing
 * to count leaves; nothing shows while no thread is open. Each half shows
 * its number, and, within an element with `COUNTS_EXPAND`, its words too on
 * hover. It shows alike wherever it is, on an icon too.
 */
export function ThreadCounts({ waiting, open }: { waiting: number; open: number }) {
  if (open === 0) return null;
  const height = 20;
  const half = { px: 0.75, minWidth: height, textAlign: "center", whiteSpace: "nowrap" } as const;
  const words = (count: number, word: string) => (
    <>
      {count}
      <Box
        component="span"
        className="counts-word"
        sx={{
          display: "inline-block",
          verticalAlign: "top",
          overflow: "hidden",
          maxWidth: 0,
          opacity: 0,
          transition: "max-width 150ms ease-out, opacity 150ms ease-out",
          "@media (prefers-reduced-motion: reduce)": { transition: "none" },
        }}
      >
        &nbsp;{word}
      </Box>
    </>
  );
  return (
    <Box component="span" aria-hidden sx={{ display: "inline-flex", borderRadius: 10, overflow: "hidden", fontSize: 12, fontWeight: 500, lineHeight: `${height}px`, height, flexShrink: 0 }}>
      {waiting > 0 && (
        <Box component="span" sx={{ ...half, bgcolor: "warning.main", color: "warning.contrastText" }}>
          {words(waiting, "wait")}
        </Box>
      )}
      {/* White on this dark grey has a contrast of 10:1, readable in both the light and the dark theme. */}
      {open > waiting && (
        <Box component="span" sx={{ ...half, bgcolor: "grey.800", color: "common.white" }}>
          {words(open, "open")}
        </Box>
      )}
    </Box>
  );
}

/**
 * The badge of some open threads: `ThreadCounts` for them, which opens a
 * list of them right there, in `groups` where given, opening on the first
 * that holds a thread. Nothing shows while none is open.
 */
export const ThreadCountBadge = observer(function ThreadCountBadge({ listed, groups }: { listed: readonly ListedThread[]; groups?: readonly ThreadGroup[] }) {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  // Where the list opened, at the badge's bottom left: it stays there while the badge changes its width.
  const [openAt, setOpenAt] = useState<{ top: number; left: number } | null>(null);
  const leave = useLeaving(() => setOpenAt(null));
  const keptFocus = useKeptFocus();
  if (listed.length === 0 && openAt == null) return null;
  const waiting = listed.filter(({ thread }) => waitsForSpecOwner(thread)).length;
  const counts = countText(waiting, listed.length);
  // Groups have a fixed size, so switching them never resizes the list.
  const size = groups == null ? ({ maxHeight: "min(60vh, 520px)", overflowY: "auto" } as const) : ({ height: "min(60vh, 320px)", display: "flex", flexDirection: "column" } as const);
  return (
    <>
      <ButtonBase
        aria-label={`${counts === "" ? "No open threads" : counts}. List them`}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.stopPropagation();
          const { bottom, left } = event.currentTarget.getBoundingClientRect();
          setOpenAt({ top: bottom, left });
        }}
        sx={[{ borderRadius: 10, flexShrink: 0 }, COUNTS_EXPAND] as SxProps<Theme>}
      >
        <ThreadCounts waiting={waiting} open={listed.length} />
      </ButtonBase>
      {/* A thread opens over it, so the focus may leave it. */}
      <Popover
        open={openAt != null}
        anchorReference="anchorPosition"
        anchorPosition={openAt ?? undefined}
        disableEnforceFocus
        onClose={() => setOpenAt(null)}
        slotProps={{ paper: { ...SHOWS_PROJECT, ref: keptFocus, role: "dialog", "aria-label": counts === "" ? "Open threads" : counts, sx: { width: "min(640px, calc(100vw - 32px))", p: 2, ...size } } }}
      >
        <LeaveProvider value={leave}>
          <ItemPreviewProvider>
            {groups == null ? (
              <ListedThreads threads={listed} empty="No thread is open here." />
            ) : (
              <GroupedThreads groups={groups} first={(groups.find(({ threads }) => threads.length > 0) ?? groups[0]!).id} />
            )}
          </ItemPreviewProvider>
        </LeaveProvider>
      </Popover>
    </>
  );
});

/** The badge of the open threads of a module or the product level, as `useScopeOpenThreads` lists them, as its card in the list of modules shows it. */
export const ScopeOpenThreads = observer(function ScopeOpenThreads({ scopeId }: { scopeId: string }) {
  return <ThreadCountBadge listed={useScopeOpenThreads(scopeId)} />;
});

/** The badge of the open threads an agent works on and those it reviews, as `useAgentThreadGroups` groups them, a thread in both counted once, beside when the agent was last active. */
export const AgentOpenThreads = observer(function AgentOpenThreads({ agentId }: { agentId: string }) {
  const groups = useAgentThreadGroups(agentId);
  const listed = new Map(groups.flatMap(({ threads }) => threads.map((each) => [each.key, each] as const)));
  return <ThreadCountBadge listed={[...listed.values()]} groups={groups} />;
});

/**
 * The open threads of a module or the product level that `threadCountPlaces`
 * counts on `place`: one of its registers, or, by null, its name.
 */
export function useOpenThreadsCountedOn(scopeId: string, place: string | null): ListedThread[] {
  const { holds } = useCascades().view;
  const store = useDelegation().scopeStore(scopeId);
  const listed = useScopeOpenThreads(scopeId);
  if (store == null) return [];
  const places = threadCountPlaces(
    scopeId,
    listed.map(({ key, scopeId: each, thread }) => ({ key, scopeId: each, register: thread.register })),
    holds,
    (unitId) => store.unitState(unitId)?.register ?? null,
  );
  return listed.filter(({ key }) => places.get(key) === place);
}

/** The badge of the open threads of a module or the product level whose work there is in two of its registers or more, beside its name in the top bar. */
export const ScopeNameThreads = observer(function ScopeNameThreads({ scopeId }: { scopeId: string }) {
  return <ThreadCountBadge listed={useOpenThreadsCountedOn(scopeId, null)} />;
});

/** The badge of the open threads of the shown module or product level whose work there is in `register` alone, on the register's button. */
export const RegisterOpenThreads = observer(function RegisterOpenThreads({ register }: { register: string }) {
  return <ThreadCountBadge listed={useOpenThreadsCountedOn(useDelegation().shownScopeId, register)} />;
});
