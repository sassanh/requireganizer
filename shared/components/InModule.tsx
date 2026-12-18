"use client";

import { type ReactNode, useCallback, useContext, useMemo } from "react";

import { requestPlace } from "lib/placeRequests";
import type { Store } from "store";
import { type OpenUnit, unitOpenerContext, useLeave, workflowViewContext } from "workflow/ui";

/**
 * What shows a module's units and threads away from the register the page
 * shows, such as a list of them, read in that module: opening a unit or a
 * thread there shows it in its module and register in the project now, once
 * the overlays around it close. Each item in it is named as the page around
 * it names it.
 */
export default function InModule({
  store,
  scopeId,
  namedFrom: given,
  children,
}: {
  store: Store;
  scopeId: string;
  /** The module items are named from, where nothing around it names them, such as outside every register. */
  namedFrom?: Store;
  children: ReactNode;
}) {
  // Items are named as the page around names them: where it shows another module, from that module.
  const around = useContext(workflowViewContext);
  const namedFrom = around == null ? given : (around.namedFrom ?? around.module);
  const view = useMemo(() => ({ module: store, workflow: store.workflow, preview: null, ...(namedFrom == null || namedFrom === store ? {} : { namedFrom }) }), [store, namedFrom]);
  const leave = useLeave();
  const openUnit = useCallback<OpenUnit>(
    (place) => {
      leave();
      requestPlace({ scopeId: place.module ?? scopeId, register: place.register, unitId: place.unitId }, { leavePreview: true, message: place.message ?? null });
    },
    [scopeId, leave],
  );
  return (
    <workflowViewContext.Provider value={view}>
      <unitOpenerContext.Provider value={openUnit}>{children}</unitOpenerContext.Provider>
    </workflowViewContext.Provider>
  );
}
