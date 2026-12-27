"use client";

import { Divider, Stack } from "@mui/material";
import { observer } from "mobx-react-lite";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { previewMarksOf } from "history/ui";
import { type AskedPlace, noteShownFocus } from "lib/placeRequests";
import { stepHref, unitHref } from "lib/routes";
import { useProject } from "projectContext";
import { useStore } from "store";
import { currentEntryKey, currentOpener, ItemPreviewProvider, type OpenUnit, type RevealRequest, recordOpener, returnToOpener, RegisterNavigation, RegisterView, subscribeToEntries, unitOpenerContext, type WorkflowNavigation, workflowNavigationContext, workflowViewContext } from "workflow/ui";


/** The unit or thread message an address focuses, to reveal once it shows; as it was `asked` for, if it was. */
function revealRequestOf(search: URLSearchParams, asked: AskedPlace | null = null): RevealRequest | null {
  const unitId = search.get("unit");
  if (unitId == null) return null;
  const threadId = search.get("thread");
  const index = Number(search.get("message") ?? Number.NaN);
  return { unitId, message: threadId == null || !Number.isInteger(index) ? null : { threadId, index }, keepsFocus: asked?.keepsFocus ?? false };
}

/**
 * What is open, a module or the product level: its registers beside the one
 * the page shows. `asked`, while not null, says that the place the address
 * names was asked for, until `onAskedTaken` is told it is taken.
 */
const Factory = observer(function Factory({ asked, onAskedTaken }: { asked: AskedPlace | null; onAskedTaken: (asked: AskedPlace) => void }) {
  const store = useStore();
  const { shownId, preview, reportFocus, withFocusMove } = useProject();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const workflow = store.workflow;

  const requested = searchParams.get("step");
  const register = workflow.isRegister(requested) ? requested : workflow.firstRegister;

  // The address focuses a unit when the page opens on it, when an item is
  // opened where it is named, and when the browser goes back or forward.
  const [revealRequest, setRevealRequest] = useState(() => revealRequestOf(searchParams, asked));
  useEffect(() => {
    const onPopState = () => setRevealRequest(revealRequestOf(new URL(window.location.href).searchParams));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // A place asked for, such as after undo, takes the focus each time, also when the address named it already, unless what has the focus keeps it; with no unit, the register itself does.
  const [registerFocusRequest, setRegisterFocusRequest] = useState<AskedPlace | null>(null);
  const openedFor = useRef(asked);
  useEffect(() => {
    if (asked == null) return;
    const request = revealRequestOf(searchParams, asked);
    // What the page opened on is being revealed already.
    if (asked !== openedFor.current) setRevealRequest(request);
    if (request == null) setRegisterFocusRequest(asked);
    onAskedTaken(asked);
  }, [asked, searchParams, onAskedTaken]);

  // Where the focus is, told to the project once each time it moves.
  const reported = useRef<string | null>(null);
  const focused = useMemo(
    () => (unitId: string | null) => {
      const place = { scopeId: shownId, register, unitId };
      noteShownFocus(place);
      const key = JSON.stringify(place);
      if (key === reported.current) return;
      reported.current = key;
      reportFocus(place);
    },
    [shownId, register, reportFocus],
  );

  // The entry shown, so the way back to where it was opened from follows the browser's history.
  const entryKey = useSyncExternalStore(subscribeToEntries, currentEntryKey, () => null);
  const opener = useMemo(() => (entryKey == null ? null : currentOpener()), [entryKey]);

  // Opening a unit reads the address as it is when it opens, so it stays the same function as the page moves.
  const shown = useRef({ searchParams, pathname, register });
  useLayoutEffect(() => {
    shown.current = { searchParams, pathname, register };
  }, [searchParams, pathname, register]);
  const openUnit = useCallback<OpenUnit>(
    (place, from) => {
      const { searchParams: query, pathname: path, register: shownRegister } = shown.current;
      const search = query.toString();
      if (from != null) window.history.replaceState(null, "", unitHref(path, search, { step: shownRegister, unit: from.unitId, message: from.message }));
      recordOpener(from);
      // The page reveals the unit itself; Next's own scroll and focus would take the focus from it.
      const message = place.message ?? null;
      router.push(unitHref(path, search, { ...(place.module == null ? {} : { module: place.module }), step: place.register, unit: place.unitId, message }), { scroll: false });
      setRevealRequest({ unitId: place.unitId, message });
    },
    [router],
  );

  const navigation = useMemo<WorkflowNavigation>(
    () => ({
      opener: opener == null ? null : { place: opener.place },
      returnToOpener,
      revealRequest,
      revealed: (request) => setRevealRequest((current) => (current === request ? null : current)),
      registerFocusRequest,
      registerFocused: (request) => setRegisterFocusRequest((current) => (current === request ? null : current)),
      focused,
      withFocusMove,
    }),
    [revealRequest, opener, registerFocusRequest, focused, withFocusMove],
  );

  const previewMarks = useMemo(() => (preview == null ? null : previewMarksOf(preview.difference, shownId)), [preview, shownId]);
  const view = useMemo(() => ({ module: store, workflow, preview: previewMarks }), [store, workflow, previewMarks]);
  return (
    <workflowViewContext.Provider value={view}>
      <workflowNavigationContext.Provider value={navigation}>
        <unitOpenerContext.Provider value={openUnit}>
        <ItemPreviewProvider>
        <Stack direction="row" sx={{ minHeight: 0, height: "100%", width: "100%", flexGrow: 1 }}>
          <RegisterNavigation
            selected={register}
            onSelect={(next) => {
              setRevealRequest(null);
              router.push(stepHref(pathname, searchParams.toString(), next));
            }}
          />
          <Divider orientation="vertical" flexItem />
          {/* A register mounts afresh for each module and earlier state it shows, so it shows as a register opens: the cards near the screen first. */}
          <RegisterView key={`${register} ${shownId} ${preview == null ? "now" : `${preview.target.kind} ${preview.target.id}`}`} register={register} />
        </Stack>
        </ItemPreviewProvider>
        </unitOpenerContext.Provider>
      </workflowNavigationContext.Provider>
    </workflowViewContext.Provider>
  );
});

export default Factory;
