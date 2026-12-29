"use client";

import { observer } from "mobx-react-lite";
import { Fragment, useContext } from "react";

import { parkedReturnOf } from "cascades";
import InModule from "components/InModule";
import type { NamedUnit, UnitText } from "lib/errors";
import { projectContext } from "projectContext";
import type { Store } from "store";
import { parseUnitId, type Thread, threadPlace } from "workflow";
import { ItemChip, ItemPreviewProvider, unitOpenerContext } from "workflow/ui";

/** An item the project does not hold yet, which a parked thread's cascade would bring back, as its chip: it previews the item's text as the cascade keeps it, and opens that thread. */
function ParkedItemChip({ unit, thread, text }: { unit: NamedUnit; thread: Thread; text: string }) {
  // InModule gives it, opening the thread in the thread's module.
  const openUnit = useContext(unitOpenerContext)!;
  return (
    <ItemChip
      itemId={parseUnitId(unit.unitId).itemId}
      parked={{ label: unit.label, text }}
      onOpen={() => openUnit({ module: null, register: thread.register, unitId: threadPlace(thread), message: { threadId: thread.id, index: Math.max(0, thread.messages.length - 1) } }, null)}
    />
  );
}

/** A unit a notice names, as its chip, named as the module the page shows names it; by its label once the project no longer holds it. */
const NoticeUnit = observer(function NoticeUnit({ unit, scopeStore, shownId }: { unit: NamedUnit; scopeStore: (scopeId: string) => Store | null; shownId: string }) {
  const namedFrom = scopeStore(shownId);
  const address = parseUnitId(unit.unitId);
  // A unit of an archived module, which the page shows nothing of, is named from the module the page shows, and its chip opens nothing.
  const apart = scopeStore(unit.scopeId) == null && namedFrom?.namedItem(address.itemId)?.takesPart === false;
  const scopeId = apart ? shownId : unit.scopeId;
  const store = scopeStore(scopeId);
  // An item is found wherever the project holds it; a coverage or an impact only in its own module or the product level, which gives its register.
  const register = address.kind === "item" ? null : apart ? address.stage : (store?.unitState(unit.unitId)?.register ?? null);
  if (store == null) return <>{unit.label}</>;
  if (store.namedItem(address.itemId) == null) {
    // An item a parked thread added is out of the project until the thread is unparked; its parked change still shows what it says.
    const parked = address.kind === "item" ? parkedReturnOf(store.threads, address.itemId) : null;
    if (parked == null || !store.workflow.isKind(parked.change.kind)) return <>{unit.label}</>;
    return (
      <InModule store={store} scopeId={scopeId} {...(namedFrom == null ? {} : { namedFrom })}>
        <ParkedItemChip unit={unit} thread={parked.thread} text={store.shownText(parked.change.kind, parked.change.after.content)} />
      </InModule>
    );
  }
  if (address.kind !== "item" && register == null) return <>{unit.label}</>;
  return (
    <InModule store={store} scopeId={scopeId} {...(namedFrom == null ? {} : { namedFrom })}>
      <ItemChip itemId={address.itemId} as={address.kind === "item" ? null : { kind: address.kind, unitId: unit.unitId, register: register! }} />
    </InModule>
  );
});

/** A notice's text with each unit it names as the unit's chip, which previews and opens the unit as every chip does. */
const NoticeText = observer(function NoticeText({ text }: { text: UnitText }) {
  const project = useContext(projectContext);
  if (project?.status !== "ready") return <>{String(text)}</>;
  return (
    <ItemPreviewProvider>
      {text.parts.map((part, index) =>
        typeof part === "string" ? <Fragment key={index}>{part}</Fragment> : <NoticeUnit key={index} unit={part} scopeStore={project.moduleStore} shownId={project.shownId} />,
      )}
    </ItemPreviewProvider>
  );
});

export default NoticeText;
