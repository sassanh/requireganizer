import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getObserverTree, isComputedProp, isObservableArray, isObservableMap, isObservableProp } from "mobx";
import { getMembers, type IAnyStateTreeNode, walk } from "mobx-state-tree";

import { blankProjectState, createProjectStore, PRODUCT_LEVEL_ID } from "../modules/modules";
import { newId } from "../shared/utilities";

/** How many derivations observe the observables of a project's whole tree directly: its properties, views, arrays and maps. */
function observersOf(project: IAnyStateTreeNode): number {
  const direct = (tree: ReturnType<typeof getObserverTree>): number => tree.observers?.length ?? 0;
  let count = 0;
  walk(project, (node) => {
    if (isObservableArray(node) || isObservableMap(node)) {
      count += direct(getObserverTree(node));
      return;
    }
    const members = getMembers(node);
    for (const name of [...Object.keys(members.properties), ...members.views]) {
      if (isObservableProp(node, name) || isComputedProp(node, name)) count += direct(getObserverTree(node, name));
    }
  });
  return count;
}

describe("trial copies", () => {
  it("leave nothing of a write's, a try's or a move's trial copies observing the live project", () => {
    const project = createProjectStore(blankProjectState(), []);
    project.enableModules("Lending");
    project.addModule("Catalog");
    const [lending, catalog] = project.listedModules.map(({ content }) => content);
    const productLevel = project.productLevel;
    lending!.writeItems([
      { type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Start." }, references: [], dependencies: [] },
      { type: "add", id: newId(), register: "domain-model", kind: "thing", content: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A book lent to a member." }, references: [], dependencies: [] },
    ]);
    const purpose = lending!.itemsOf("module-overview")[0]!.id;
    const thing = lending!.itemsOf("domain-model")[0]!.id;
    /** A write, a try and a move round the product level and both modules, ending as it began. */
    const round = (count: number) => {
      lending!.writeItems([{ type: "change", item: purpose, content: { text: `Text ${count}.` } }]);
      catalog!.registersClosedBy([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: `Other ${count}.` }, references: [], dependencies: [] }]);
      lending!.moveItems([thing], { scope: project.idOf(catalog!), register: "domain-model" });
      catalog!.moveItems([thing], { scope: PRODUCT_LEVEL_ID, register: "domain-model" });
      productLevel.moveItems([thing], { scope: project.idOf(lending!), register: "domain-model" });
    };
    round(0);
    const observing = observersOf(project);
    for (let count = 1; count <= 3; count += 1) round(count);
    assert.equal(observersOf(project), observing);
  });
});
