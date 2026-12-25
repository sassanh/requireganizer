import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CascadesHost } from "../modules/cascades/host";
import type { MadeChange } from "../modules/cascades/record";
import { Desk } from "../modules/delegation/desk";
import { blankProjectState, createProjectStore, type ProjectStore } from "../modules/modules";
import type { ProjectSession } from "../shared/project-session";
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

/**
 * Catalog and Billing, Billing's requirements depending on Catalog's, all
 * signed up to Requirements; a thread on Catalog's Requirements whose
 * cascade changed Catalog's requirement, which puts Billing's out of date;
 * with Delegation reading what a Review request in it may cover.
 */
function billingWaitsOnCatalog() {
  let project: ProjectStore | null = null;
  const session = {
    getSnapshot: () => ({ status: "ready", store: project, activeProject: { id: "p" } }),
    provideThreadRules: () => {},
    keepBeside: () => {},
    change: (_kind: string, change: () => unknown) => change(),
  };
  const cascades = new CascadesHost(session as unknown as ProjectSession, () => {});
  project = createProjectStore(blankProjectState(), [], { threadRules: cascades.desk.cascadesOf });
  project.enableModules("Lending");
  const catalogId = project.addModule("Catalog");
  const billingId = project.addModule("Billing");
  const scope = (id: string) => project!.allScopes.find((each) => project!.idOf(each) === id)!;
  const [catalog, billing] = [scope(catalogId), scope(billingId)];
  const [c, first, second] = [newId(), newId(), newId()];
  catalog.writeItems([requirement(c, "list each product.", signedToNeeds(catalog), [])]);
  signAll(catalog, "requirements");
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
  cascades.desk.noteWork(place, { kind: "spec owner" }, null, [{ itemId: c, kind: "requirement", before, after: catalog.versionOf(c)! } satisfies MadeChange]);
  const delegation = new Desk(() => project, () => {}, cascades);
  const parts = () => delegation.reviewParts(place).parts.map(({ scopeId, register }) => [scopeId, register]);
  const front = () => cascades.desk.front(place).map(({ scopeId, register }) => [scopeId, register]);
  return { cascades, delegation, catalog, billing, catalogId, billingId, first, place, parts, front };
}

describe("what a Review request in a thread with a cascade may cover", () => {
  it("is exactly the cascade's front, so a stage waiting on another module's unsigned items is not offered", () => {
    const { cascades, delegation, catalog, billingId, first, place, parts, front } = billingWaitsOnCatalog();
    // The cascade holds Billing's requirements, out of date through Catalog's, which is not signed yet.
    assert.equal(cascades.desk.live().holdOf(place.threadId)?.units.has(first), true);
    assert.deepEqual(parts(), front());
    assert.ok(!parts().some(([scopeId]) => scopeId === billingId));
    assert.equal(delegation.reviewParts(place).held, true);

    // Catalog's requirement and the coverage it left signed: Billing's requirements are at the front, and offered.
    signAll(catalog, "requirements");
    assert.deepEqual(parts(), front());
    assert.ok(parts().some(([scopeId, register]) => scopeId === billingId && register === "requirements"));
    // Each part still covers every unit the cascade holds there.
    const billingPart = delegation.reviewParts(place).parts.find(({ scopeId }) => scopeId === billingId)!;
    const held = [...cascades.desk.live().holdOf(place.threadId)!.units].filter(([unitId, store]) => store.unitState(unitId)?.register === "requirements" && cascades.desk.live().project.idOf(store) === billingId);
    assert.deepEqual(new Set(billingPart.units), new Set(held.map(([unitId]) => unitId)));
  });
});
