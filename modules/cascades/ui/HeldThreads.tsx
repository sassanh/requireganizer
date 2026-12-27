"use client";

import { Chip } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useCallback, useEffect, useState } from "react";

import InModule from "components/InModule";
import { inListOrder, threadPlace } from "workflow";
import { THREAD_BUTTON, ThreadRow, useWorkflowNavigation, useWorkflowView } from "workflow/ui";

import type { NamedThread } from "../view";
import { useCascades } from "./context";
import ThreadOverPage from "./ThreadOverPage";

/** Opens a thread over the register shown, at a unit's chip, or closes the one opened there, as the register's `HeldThreads` gives it; null while none shows. */
let openAtUnit: ((holder: NamedThread, chip: HTMLElement) => void) | null = null;

/** Beside a unit's actions, on a unit a cascade holds: that thread, opened over the page at the chip. */
export const UnitHeld = observer(function UnitHeld({ unitId }: { unitId: string }) {
  const holder = useCascades().view.holds[unitId];
  if (holder == null) return null;
  return (
    <Chip
      size="small"
      variant="outlined"
      label={`Held by “${holder.label}”`}
      aria-label={`Held by the cascade of “${holder.label}”. Open the thread`}
      {...{ [THREAD_BUTTON]: true }}
      onClick={(event) => openAtUnit?.(holder, event.currentTarget)}
    />
  );
});

/** The thread opened over a register, where it opened, and the tab with the unit it was opened at, or null for one opened from its row. */
interface OpenedHere {
  holder: NamedThread;
  anchor: HTMLElement;
  tab: string | null;
}

/**
 * After a register's own open threads: each open thread of another place,
 * of any module or the product level, whose cascade's Hold has a unit in the
 * register, as the row a thread of the register shows as, opening the same
 * thread. It shows only while its Hold has a unit here, so not once that is
 * signed, the thread is resolved or its cascade is parked. The row opens the
 * thread right here, over the page, as a unit it holds opens it, with a way
 * to go to where it is. The thread opened stays open once its row, or the
 * unit it was opened at, is gone; the register showing another `tab` closes
 * one opened at a unit, but for an undo in the thread, which keeps the focus
 * there.
 */
export const HeldThreads = observer(function HeldThreads({ register, tab }: { register: string; tab: string }) {
  const cascades = useCascades();
  const { module } = useWorkflowView();
  const { revealRequest } = useWorkflowNavigation();
  const [opened, setOpened] = useState<OpenedHere | null>(null);
  if (opened?.tab != null && opened.tab !== tab) setOpened(revealRequest?.keepsFocus === true ? { ...opened, tab } : null);
  const close = useCallback(() => setOpened(null), []);
  const open = useCallback((asked: OpenedHere) => setOpened((current) => (current?.anchor === asked.anchor ? null : asked)), []);
  useEffect(() => {
    const provided = (holder: NamedThread, anchor: HTMLElement) => open({ holder, anchor, tab });
    openAtUnit = provided;
    return () => {
      if (openAtUnit === provided) openAtUnit = null;
    };
  }, [open, tab]);
  const own = new Set(module.threadsOfRegister(register).map(({ id }) => id));
  const shown = new Map<string, NamedThread>();
  for (const [unitId, holder] of Object.entries(cascades.view.holds)) {
    const key = `${holder.scopeId} ${holder.threadId}`;
    if (shown.has(key) || own.has(holder.threadId) || module.unitState(unitId)?.register !== register) continue;
    shown.set(key, holder);
  }
  const rows = [...shown.values()].flatMap((holder) => {
    const store = cascades.scopeStore(holder.scopeId);
    const thread = store?.threads.find(({ id }) => id === holder.threadId);
    return store == null || thread == null || thread.resolution != null ? [] : [{ holder, store, thread }];
  });
  return (
    <>
      {inListOrder(rows, ({ thread }) => thread).map(({ holder, store, thread }) => (
        <InModule key={`${holder.scopeId} ${thread.id}`} store={store} scopeId={holder.scopeId}>
          <ThreadRow register={thread.register} place={threadPlace(thread)} hereLabel={holder.label} onOpenHere={(anchor) => open({ holder, anchor, tab: null })} />
        </InModule>
      ))}
      {opened != null && (
        <ThreadOverPage key={`${opened.holder.scopeId} ${opened.holder.threadId}`} scopeId={opened.holder.scopeId} threadId={opened.holder.threadId} anchor={opened.anchor} title={() => opened.holder.label} onClose={close} />
      )}
    </>
  );
});
