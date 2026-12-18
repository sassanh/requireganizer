"use client";

import { createContext, useContext } from "react";

import type { Store } from "store";

import type { DelegationClient } from "../client";
import type { AssignTarget, DelegationView } from "../host";

/** Delegation as the page reads it: the host's view and the page's own readings of places. */
export interface DelegationPageValue {
  client: DelegationClient;
  view: DelegationView;
  /** The id of the module or the product level the page shows. */
  shownScopeId: string;
  /** The product level, while the project has modules, and every listed module, in the order the page lists them, each with the name people read it by, none while the project has no modules. */
  scopes: readonly { id: string; name: string | null }[];
  /** The model of a module or of the product level the page holds, by its id; null for one it holds none of. */
  scopeStore: (scopeId: string) => Store | null;
  /** Run `run`, assigning the thread of each message from the spec owner it sends to `to`, or to none. */
  withAssignment: <Value>(to: AssignTarget | null, run: () => Value) => Value;
}

export const delegationContext = createContext<DelegationPageValue | null>(null);

export function useDelegation(): DelegationPageValue {
  const value = useContext(delegationContext);
  if (value == null) throw new Error("useDelegation must be used inside the page's providers.");
  return value;
}

/** The module or the product level a thread was opened from, by its id, such as the one whose card's badge listed it; null where nothing names one, so the shown one counts. */
export const openedFromContext = createContext<string | null>(null);

/** The module or the product level the open thread was opened from: the one `openedFromContext` names, or else the one the page shows. */
export function useOpenedFrom(): string {
  const openedFrom = useContext(openedFromContext);
  const { shownScopeId } = useDelegation();
  return openedFrom ?? shownScopeId;
}
