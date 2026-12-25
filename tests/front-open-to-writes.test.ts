import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CascadesDesk } from "../modules/cascades/desk";
import type { MadeChange } from "../modules/cascades/record";
import { blankProjectState, createProjectStore, type ProjectStore } from "../modules/modules";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";

type Change = Parameters<Store["writeItems"]>[0][number];

const requirement = (id: string, obligation: string, story: string, dependencies: string[]): Change => ({ type: "add", id, register: "requirements", kind: "requirement", content: { obligation, type: "functional" }, references: [story], dependencies });

function signAll(store: Store, ...registers: string[]): void {
  for (const register of registers) {
    for (let round = 0; round < 5; round += 1) {
      for (const { unitId } of store.registerUnits(register)) if (store.signable(unitId)) store.sign(unitId, store.signingCovers(unitId)!);
    }
  }
}

/** Sign a module up to Needs, with one user story, which it returns. */
function signedToNeeds(store: Store): string {
  const [capability, feature, user, story] = [newId(), newId(), newId(), newId()];
  store.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(store, "module-overview");
  store.writeItems([{ type: "add", id: capability, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(store, "capabilities");
  store.writeItems([
    { type: "add", id: feature, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [capability] }, references: [], dependencies: [] },
    { type: "add", id: user, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll(store, "features-and-target-users");
  store.writeItems([{ type: "add", id: story, register: "needs", kind: "user-story", content: { targetUsers: [user], outcome: "to sign stages in order", reason: "work rests on settled work" }, references: [feature], dependencies: [] }]);
  signAll(store, "needs");
  return story;
}

describe("the front of a cascade in a module that waits for another module", () => {
  it("leaves out a later stage while an earlier one holds something unsigned, and shows the earlier one once it can be worked on", () => {
    const holder: { project: ProjectStore | null } = { project: null };
    const desk = new CascadesDesk(() => holder.project, () => {});
    const project = createProjectStore(blankProjectState(), [], { threadRules: desk.cascadesOf });
    holder.project = project;
    project.enableModules("Lending");
    const catalogId = project.addModule("Catalog");
    const billingId = project.addModule("Billing");
    const scope = (id: string) => project.allScopes.find((each) => project.idOf(each) === id)!;
    const [catalog, billing] = [scope(catalogId), scope(billingId)];
    const [c, first, second] = [newId(), newId(), newId()];
    catalog.writeItems([requirement(c, "list each product.", signedToNeeds(catalog), [])]);
    signAll(catalog, "requirements");
    // Billing's first requirement depends on Catalog's, and its second only on its first.
    billing.writeItems([{ type: "add", id: newId(), register: "module-dependencies", kind: "module-dependency", content: { module: catalogId }, references: [], dependencies: [] }]);
    signAll(billing, "module-dependencies");
    const story = signedToNeeds(billing);
    billing.writeItems([requirement(first, "bill each product.", story, [c])]);
    signAll(billing, "requirements");
    billing.writeItems([requirement(second, "send each bill.", story, [first])]);
    signAll(billing, "requirements");

    const place = { scopeId: catalogId, threadId: catalog.openRegisterThread("requirements", "List only products on sale.") };
    const before = catalog.versionOf(c)!;
    catalog.writeItems([{ type: "change", item: c, content: { ...catalog.storedIndex.get(c)!.item.content, obligation: "list each product on sale." } }], null, place.threadId);
    const made: MadeChange = { itemId: c, kind: "requirement", before, after: catalog.versionOf(c)! };
    desk.noteWork(place, { kind: "spec owner" }, null, [made]);
    const front = () => desk.work(place).front.map(({ scopeId, register }) => [scopeId, register]);

    // Billing's requirements wait for Catalog's to be signed, so nothing in Billing can be worked on, its acceptance criteria included.
    assert.notEqual(desk.live().closedToWrites(billingId, place.threadId, "acceptance-criteria"), null);
    assert.deepEqual(front(), [[catalogId, "requirements"]]);

    // The coverage of Catalog's story, left without a signature by the change, still holds Billing's requirements back.
    catalog.sign(c, catalog.signingCovers(c)!);
    assert.deepEqual(front(), [[catalogId, "requirements"]]);

    signAll(catalog, "requirements");
    assert.deepEqual(front().filter(([scopeId]) => scopeId === billingId), [[billingId, "requirements"]]);
  });
});
