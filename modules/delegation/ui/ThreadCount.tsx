"use client";

import { Box, ButtonBase, Popover, Stack, type SxProps, type Theme, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { useCascades } from "cascades/ui";
import { ItemPreviewProvider, useWaitsForSpecOwner } from "workflow/ui";

import { threadCountPlaces } from "../threadCounts";
import { useDelegation } from "./context";
import { Listed, type ListedThread, useScopeOpenThreads } from "./ThreadList";

/** The counts a thread badge shows in full: how many wait for the spec owner and how many are open, each only where it shows. */
export function countText(waiting: number, open: number): string {
  return [...(waiting > 0 ? [`${waiting} wait`] : []), ...(open > waiting ? [`${open} open`] : [])].join(" · ");
}

/**
 * On the element a thread badge is in, such as the badge itself or a button
 * it marks: hovering over it or giving it the focus shows the badge's
 * counts in full.
 */
export const COUNTS_EXPAND: SxProps<Theme> = {
  "& .counts-full": { display: "none" },
  "&:hover .counts-full, &:focus-visible .counts-full": { display: "inline" },
  "&:hover .counts-short, &:focus-visible .counts-short": { display: "none" },
};

/**
 * A thread badge as it shows, one joined shape: on the left, in the
 * attention colour, how many threads wait for the spec owner; on the right,
 * in grey, how many are open, those waiting included. A half with nothing
 * to count leaves; nothing shows while no thread is open. Each half shows
 * its number, and, within an element with `COUNTS_EXPAND`, its words too on
 * hover.
 */
export function ThreadCounts({ waiting, open }: { waiting: number; open: number }) {
  if (open === 0) return null;
  const half = { px: 0.75, minWidth: 20, textAlign: "center", whiteSpace: "nowrap" } as const;
  const words = (count: number, word: string) => (
    <>
      <span className="counts-short">{count}</span>
      <span className="counts-full">
        {count} {word}
      </span>
    </>
  );
  return (
    <Box component="span" aria-hidden sx={{ display: "inline-flex", borderRadius: 10, overflow: "hidden", fontSize: 12, lineHeight: "20px", height: 20, flexShrink: 0 }}>
      {waiting > 0 && (
        <Box component="span" sx={{ ...half, bgcolor: "warning.main", color: "warning.contrastText" }}>
          {words(waiting, "wait")}
        </Box>
      )}
      {open > waiting && (
        <Box component="span" sx={{ ...half, color: "text.primary", bgcolor: (theme) => (theme.palette.mode === "dark" ? theme.palette.grey[700] : theme.palette.grey[300]) }}>
          {words(open, "open")}
        </Box>
      )}
    </Box>
  );
}

/**
 * The badge of some open threads: `ThreadCounts` for them, which opens a
 * list of them right there, those waiting for the spec owner first and
 * marked in the attention colour, each row as the lists of threads show it.
 * Nothing shows while none is open.
 */
export const ThreadCountBadge = observer(function ThreadCountBadge({ listed }: { listed: readonly ListedThread[] }) {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (listed.length === 0 && anchor == null) return null;
  const waiting = listed.filter(({ thread }) => waitsForSpecOwner(thread));
  const rest = listed.filter(({ thread }) => !waitsForSpecOwner(thread));
  const counts = countText(waiting.length, listed.length);
  const row = (each: ListedThread, waits: boolean) => (
    <Box key={each.key} sx={{ borderLeft: 3, borderColor: waits ? "warning.main" : "transparent", pl: 1 }}>
      <Listed listed={each} onGo={() => setAnchor(null)} />
    </Box>
  );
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
        <ItemPreviewProvider>
          {listed.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No thread is open here.
            </Typography>
          ) : (
            <Stack spacing={0.75}>
              {waiting.map((each) => row(each, true))}
              {rest.map((each) => row(each, false))}
            </Stack>
          )}
        </ItemPreviewProvider>
      </Popover>
    </>
  );
});

/** The badge of the open threads of a module or the product level, as `useScopeOpenThreads` lists them, as its card in the list of modules shows it. */
export const ScopeOpenThreads = observer(function ScopeOpenThreads({ scopeId }: { scopeId: string }) {
  return <ThreadCountBadge listed={useScopeOpenThreads(scopeId)} />;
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
