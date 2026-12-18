"use client";

import { Box, ButtonBase, Popover, Stack, type SxProps, type Theme, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { useCascades } from "cascades/ui";
import { ItemPreviewProvider, LeaveProvider, useLeaving, useWaitsForSpecOwner } from "workflow/ui";

import { threadCountPlaces } from "../threadCounts";
import { openedFromContext, useDelegation } from "./context";
import { Listed, type ListedThread, useScopeOpenThreads } from "./ThreadList";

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
 * The badge of some open threads of `scopeId`, a module or the product
 * level: `ThreadCounts` for them, which opens a list of them right there,
 * those waiting for the spec owner first, each marked in the attention
 * colour by its own edge, each row as the lists of threads show it. A
 * thread opened from the list counts as opened from `scopeId`. Nothing
 * shows while none is open.
 */
export const ThreadCountBadge = observer(function ThreadCountBadge({ scopeId, listed }: { scopeId: string; listed: readonly ListedThread[] }) {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const leave = useLeaving(() => setAnchor(null));
  if (listed.length === 0 && anchor == null) return null;
  const waiting = listed.filter(({ thread }) => waitsForSpecOwner(thread));
  const rest = listed.filter(({ thread }) => !waitsForSpecOwner(thread));
  const counts = countText(waiting.length, listed.length);
  // A row waiting for the spec owner already shows that on its own edge, in the attention colour.
  const row = (each: ListedThread) => <Listed key={each.key} listed={each} />;
  return (
    <>
      <ButtonBase
        aria-label={`${counts === "" ? "No open threads" : counts}. List them`}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
        sx={[{ borderRadius: 10, flexShrink: 0 }, COUNTS_EXPAND] as SxProps<Theme>}
      >
        <ThreadCounts waiting={waiting.length} open={listed.length} />
      </ButtonBase>
      {/* A thread opens over it, so the focus may leave it. */}
      <Popover
        open={anchor != null}
        anchorEl={anchor}
        disableEnforceFocus
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { "aria-label": counts === "" ? "Open threads" : counts, sx: { width: "min(640px, calc(100vw - 32px))", maxHeight: "min(60vh, 520px)", overflowY: "auto", p: 2 } } }}
      >
        <LeaveProvider value={leave}>
          <openedFromContext.Provider value={scopeId}>
            <ItemPreviewProvider>
              {listed.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No thread is open here.
                </Typography>
              ) : (
                <Stack spacing={0.75}>
                  {waiting.map(row)}
                  {rest.map(row)}
                </Stack>
              )}
            </ItemPreviewProvider>
          </openedFromContext.Provider>
        </LeaveProvider>
      </Popover>
    </>
  );
});

/** The badge of the open threads of a module or the product level, as `useScopeOpenThreads` lists them, as its card in the list of modules shows it. */
export const ScopeOpenThreads = observer(function ScopeOpenThreads({ scopeId }: { scopeId: string }) {
  return <ThreadCountBadge scopeId={scopeId} listed={useScopeOpenThreads(scopeId)} />;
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
  return <ThreadCountBadge scopeId={scopeId} listed={useOpenThreadsCountedOn(scopeId, null)} />;
});

/** The badge of the open threads of the shown module or product level whose work there is in `register` alone, on the register's button. */
export const RegisterOpenThreads = observer(function RegisterOpenThreads({ register }: { register: string }) {
  const { shownScopeId } = useDelegation();
  return <ThreadCountBadge scopeId={shownScopeId} listed={useOpenThreadsCountedOn(shownScopeId, register)} />;
});
