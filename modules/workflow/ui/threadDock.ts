"use client";

import { createContext, useContext } from "react";

/**
 * Where docked threads show: the column the page keeps at its right, at the
 * full height below its bar, beside everything else the page shows. Null
 * where the page keeps none, and a docked thread then shows beside its
 * register.
 */
export const threadDockContext = createContext<HTMLElement | null>(null);

export const useThreadDock = (): HTMLElement | null => useContext(threadDockContext);
