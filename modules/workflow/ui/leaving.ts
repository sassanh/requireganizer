"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";

/**
 * Leaving where the page shows something over itself, as opening a unit or
 * going through a cascade from there does: it closes each overlay around
 * what leaves, innermost first. Outside every overlay it does nothing.
 */
const leaveContext = createContext<() => void>(() => {});

export const LeaveProvider = leaveContext.Provider;

/** Leave every overlay around the caller. */
export function useLeave(): () => void {
  return useContext(leaveContext);
}

/** Leaving from within an overlay that `close` closes: it closes it, then the overlays around it. The same function while the overlays around stay. */
export function useLeaving(close: () => void): () => void {
  const outer = useLeave();
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  return useCallback(() => {
    latest.current();
    outer();
  }, [outer]);
}
