"use client";

import { createContext, type ReactNode, useContext } from "react";

import type { Store } from "store";

import type { CascadesClient } from "../client";
import type { ThreadPlace } from "../record";
import type { CascadesView } from "../view";

/** Cascades as the page reads it: the host's view, the page's own readings of places, and what another module gives it to show. */
export interface CascadesPageValue {
  client: CascadesClient;
  view: CascadesView;
  /** The product level, while the project has modules, and every listed module, in the order the page lists them. */
  scopes: readonly { id: string; name: string | null }[];
  /** The model of a module or of the product level the page holds, by its id; null for one it holds none of. */
  scopeStore: (scopeId: string) => Store | null;
  /** The "Unpark" button of a parked thread that does not unpark directly, which asks an agent to unpark it, as another module gives it; null while none does. */
  askToUnpark: ((place: ThreadPlace) => ReactNode) | null;
  /** The way to send `text` as a message in a thread, to the agent chosen, as another module gives it; null while none does. */
  sendInThread: ((props: { place: ThreadPlace; text: string; onSent: () => void }) => ReactNode) | null;
  /** The way to open a thread's own Review panel with one register chosen, whether it can be opened now, and how many units the request it opens with would ask to review, 0 while it cannot be opened, as another module gives it; null while none does. */
  askToReview: {
    can: (place: ThreadPlace) => boolean;
    open: (place: ThreadPlace, at: { scopeId: string; register: string }) => void;
    count: (place: ThreadPlace, at: { scopeId: string; register: string }) => number;
  } | null;
  /** What `show` gives of a way to ask an agent for something in a thread, given why nothing more is asked there now, such as while an agent has it, null while something can be, as another module says it; null while none does. */
  whyNotAsk: ((place: ThreadPlace, show: (why: string | null) => ReactNode) => ReactNode) | null;
  /** The switches in the heading of a thread's cascade front that have the "Review" and the "Address" of its rows sent as agents reply, as another module gives it; null while none does. */
  autoAssign: ((place: ThreadPlace) => ReactNode) | null;
}

export const cascadesContext = createContext<CascadesPageValue | null>(null);

export function useCascades(): CascadesPageValue {
  const value = useContext(cascadesContext);
  if (value == null) throw new Error("useCascades must be used inside the page's providers.");
  return value;
}

/** The cascade of a thread as the view shows it; null for a thread with nothing to show. */
export function useCascade(place: ThreadPlace | null): CascadesView["cascades"][number] | null {
  const { view } = useCascades();
  return place == null ? null : (view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId) ?? null);
}
