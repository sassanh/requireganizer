"use client";

import { observer } from "mobx-react-lite";
import { Fragment, useContext } from "react";

import InModule from "components/InModule";
import type { NamedUnit, UnitText } from "lib/errors";
import { projectContext } from "projectContext";
import type { Store } from "store";
import { parseUnitId } from "workflow";
import { ItemChip, ItemPreviewProvider } from "workflow/ui";

/** A unit a notice names, as its chip, named as the module the page shows names it; by its label once the project no longer holds it. */
const NoticeUnit = observer(function NoticeUnit({ unit, scopeStore, namedFrom }: { unit: NamedUnit; scopeStore: (scopeId: string) => Store | null; namedFrom: Store | null }) {
  const store = scopeStore(unit.scopeId);
  const address = parseUnitId(unit.unitId);
  // An item is found wherever the project holds it; a coverage or an impact only in its own module or the product level, which gives its register.
  const register = address.kind === "item" ? null : (store?.unitState(unit.unitId)?.register ?? null);
  if (store == null || store.namedItem(address.itemId) == null || (address.kind !== "item" && register == null)) return <>{unit.label}</>;
  return (
    <InModule store={store} scopeId={unit.scopeId} {...(namedFrom == null ? {} : { namedFrom })}>
      {/* The preview shows inside the chip's module, as the chips and mentions in it read the module they show in. */}
      <ItemPreviewProvider>
        <ItemChip itemId={address.itemId} as={address.kind === "item" ? null : { kind: address.kind, unitId: unit.unitId, register: register! }} />
      </ItemPreviewProvider>
    </InModule>
  );
});

/** A notice's text with each unit it names as the unit's chip, which previews and opens the unit as every chip does. */
const NoticeText = observer(function NoticeText({ text }: { text: UnitText }) {
  const project = useContext(projectContext);
  if (project?.status !== "ready") return <>{String(text)}</>;
  const namedFrom = project.moduleStore(project.shownId);
  return (
    <>
      {text.parts.map((part, index) =>
        typeof part === "string" ? <Fragment key={index}>{part}</Fragment> : <NoticeUnit key={index} unit={part} scopeStore={project.moduleStore} namedFrom={namedFrom} />,
      )}
    </>
  );
});

export default NoticeText;
