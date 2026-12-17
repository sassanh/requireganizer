import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { blankProjectState, createProjectStore } from "../modules/modules";
import { useNamingModule, useWorkflowView, workflowViewContext } from "../modules/workflow/ui/context";
import { itemTypedInFull, searchAt } from "../modules/workflow/ui/MentionField";
import InModule from "../shared/components/InModule";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";

/** A project with modules "Lending" and "Catalog", each with one purpose, which both give the same code. */
function twoModules() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  project.addModule("Catalog");
  const [lending, catalog] = project.listedModules.map(({ content }) => content as Store);
  const add = (store: Store) => {
    const id = newId();
    store.writeItems([{ type: "add", id, register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
    return id;
  };
  return { project, lending: lending!, catalog: catalog!, lendingItem: add(lending!), catalogItem: add(catalog!) };
}

describe("an item named where a thread shows", () => {
  it("is named from the module the page shows, read in the thread's own module", () => {
    const { lending, catalog, lendingItem, catalogItem } = twoModules();
    const Probe = () => {
      const { module } = useWorkflowView();
      const naming = useNamingModule();
      return createElement("span", null, `${module === catalog} ${naming.itemNameOf(lendingItem)} ${naming.itemNameOf(catalogItem)}`);
    };
    // Catalog's units and threads, showing in a page that shows Lending.
    const InCatalog = () => InModule({ store: catalog, scopeId: "catalog", children: createElement(Probe) });
    const markup = renderToStaticMarkup(
      createElement(
        workflowViewContext.Provider,
        { value: { module: lending, workflow: lending.workflow, preview: null } },
        createElement(InCatalog),
      ),
    );
    const code = lending.codeOf(lendingItem)!;
    assert.equal(markup, `<span>true ${code} Catalog/${catalog.codeOf(catalogItem)}</span>`);
  });
});

describe("a code typed in full in a thread message", () => {
  it("opens the list of other modules' items with that code when the text's own module has none", () => {
    const { lending, catalog, catalogItem } = twoModules();
    const code = catalog.codeOf(catalogItem)!;
    // Lending has an item with the same code; leaving it out of what Lending's text offers stands for a module without one.
    const candidates = lending.messageMentionCandidates.filter(({ ownModule }) => !ownModule);
    const search = searchAt(`See ${code}`, candidates, false);
    assert.deepEqual(search, { start: 4, typed: code, hash: false });
    assert.deepEqual(itemTypedInFull(search!, candidates.filter(({ ownCode }) => ownCode === code)), { typedInFull: true, key: catalogItem });
  });

  it("still prefers the text's own module's item when it has one", () => {
    const { lending, lendingItem, catalogItem } = twoModules();
    const code = lending.codeOf(lendingItem)!;
    const candidates = lending.messageMentionCandidates.filter(({ ownCode }) => ownCode === code);
    assert.ok(candidates.some(({ id }) => id === catalogItem));
    const search = searchAt(code, candidates, false)!;
    assert.deepEqual(itemTypedInFull(search, candidates), { typedInFull: true, key: lendingItem });
  });
});
