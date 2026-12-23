import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CascadesDesk } from "../modules/cascades/desk";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";

function signAll(content: Store, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/**
 * A module that has signed features B, C and F, and signed
 * user stories: D on B, E on C, and Y on F, D and E each depending on Y.
 * The first thread's cascade changed B and the second's C, both changes
 * signed, so the first holds D and the second E, each put out of date; no
 * cascade holds Y.
 */
function heldOnY() {
  const holder: { project: ProjectStore | null } = { project: null };
  const desk = new CascadesDesk(() => holder.project, () => {});
  const project = createProjectStore(blankProjectState(), [LEGACY_MODULE_ID], { threadRules: desk.cascadesOf });
  holder.project = project;
  const content = project.allScopes.find((scope) => scope.workflow.isRegister("needs"))!;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const [b, c, f, user] = [newId(), newId(), newId(), newId()];
  content.writeItems([
    { type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: c, register: "features-and-target-users", kind: "feature", content: { name: "Undo", description: "Stages undone.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: f, register: "features-and-target-users", kind: "feature", content: { name: "Trace", description: "Stages traced.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: user, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll(content, "features-and-target-users");
  const [d, e, y] = [newId(), newId(), newId()];
  const story = (id: string, outcome: string, feature: string, dependencies: string[]) => ({
    type: "add" as const,
    id,
    register: "needs",
    kind: "user-story",
    content: { targetUsers: [user], outcome, reason: "work rests on settled work" },
    references: [feature],
    dependencies,
  });
  content.writeItems([story(y, "to trace stages", f, []), story(d, "to sign stages in order", b, [y]), story(e, "to undo stages", c, [y])]);
  signAll(content, "needs");
  const scopeId = project.idOf(content);
  // On Requirements, so that the threads keep no stage the spec owner changes closed.
  const first = { scopeId, threadId: content.openRegisterThread("requirements", "Rename Order.") };
  const second = { scopeId, threadId: content.openRegisterThread("requirements", "Rename Undo.") };
  /** Change a feature for a thread's cascade, then sign the change and the coverage it changed in Features and Target Users. */
  const changeAndSign = (place: typeof first, itemId: string, name: string) => {
    const before = content.versionOf(itemId)!;
    content.writeItems([{ type: "change", item: itemId, content: { ...content.storedIndex.get(itemId)!.item.content, name } }]);
    desk.noteWork(place, { kind: "spec owner" }, null, [{ itemId, kind: "feature", before, after: content.versionOf(itemId)! }]);
    content.sign(itemId, content.signingCovers(itemId)!);
    signAll(content, "features-and-target-users");
  };
  /** Change user story Y as the spec owner does outside any thread. */
  const changeY = () => content.writeItems([{ type: "change", item: y, content: { ...content.storedIndex.get(y)!.item.content, outcome: "to trace every stage" } }]);
  return { desk, content, b, c, d, e, y, first, second, changeAndSign, changeY };
}

const keys = (joined: ReturnType<CascadesDesk["specOwnerJoins"]>) => [...joined.byThread.values()].map(({ place, changes }) => [place.threadId, changes.map(({ itemId }) => itemId)]);

describe("a change of the spec owner's that puts a held item out of date", () => {
  it("joins the cascade whose hold holds that item, though no cascade holds the changed item", () => {
    const { desk, b, d, y, first, changeAndSign, changeY } = heldOnY();
    changeAndSign(first, b, "Ordering");
    assert.ok(desk.live().holdOf(first.threadId)!.items.has(d));
    assert.equal(desk.live().holdOfUnit(y), null);
    const before = desk.snapshot();
    changeY();
    assert.deepEqual(keys(desk.specOwnerJoins(before)), [[first.threadId, [y]]]);
    desk.joinSpecOwnerChanges(before);
    // Y is now one of the first cascade's changes, so its hold holds Y with D.
    const hold = desk.live().holdOf(first.threadId)!;
    assert.ok(hold.items.has(y));
    assert.ok(hold.items.has(d));
  });

  it("joins no cascade when the item it puts out of date is held by none", () => {
    const { desk, y, changeY } = heldOnY();
    const before = desk.snapshot();
    changeY();
    const joined = desk.specOwnerJoins(before);
    assert.ok(joined.changedAny);
    assert.deepEqual(keys(joined), []);
    assert.equal(desk.live().holdOfUnit(y), null);
  });

  it("joins every cascade holding an item it puts out of date, so that two would hold it and it is refused", () => {
    const { desk, b, c, d, e, y, first, second, changeAndSign, changeY } = heldOnY();
    changeAndSign(first, b, "Ordering");
    changeAndSign(second, c, "Undoing");
    assert.ok(desk.live().holdOf(first.threadId)!.items.has(d));
    assert.ok(desk.live().holdOf(second.threadId)!.items.has(e));
    assert.equal(desk.live().overlapsNow().size, 0);
    const before = desk.snapshot();
    changeY();
    const joined = desk.specOwnerJoins(before);
    assert.deepEqual(keys(joined).sort(), [
      [first.threadId, [y]],
      [second.threadId, [y]],
    ].sort());
    // As the host checks a change of the spec owner's: each cascade it joins counted with it, their holds overlap on Y.
    const changing = new Map([...joined.byThread].map(([key, { changes }]) => [key, changes.map(({ itemId }) => itemId)]));
    const overlaps = [...desk.live().overlaps(changing, new Set(), before.holds).values()];
    assert.equal(overlaps.length, 1);
    assert.ok(overlaps[0]!.units.includes(y));
  });
});

/**
 * A module that has signed feature B and signed user stories D1 and D2,
 * each referencing B. The thread's cascade changed D1 and did not sign it,
 * so it holds D1 and the coverage of B that D1 and D2 rest on; no cascade
 * holds D2.
 */
function heldCoverage() {
  const holder: { project: ProjectStore | null } = { project: null };
  const desk = new CascadesDesk(() => holder.project, () => {});
  const project = createProjectStore(blankProjectState(), [LEGACY_MODULE_ID], { threadRules: desk.cascadesOf });
  holder.project = project;
  const content = project.allScopes.find((scope) => scope.workflow.isRegister("needs"))!;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const [b, user] = [newId(), newId()];
  content.writeItems([
    { type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: user, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll(content, "features-and-target-users");
  const [d1, d2] = [newId(), newId()];
  const story = (id: string, outcome: string) => ({ type: "add" as const, id, register: "needs", kind: "user-story", content: { targetUsers: [user], outcome, reason: "work rests on settled work" }, references: [b], dependencies: [] });
  content.writeItems([story(d1, "to sign stages in order"), story(d2, "to see the order of stages")]);
  signAll(content, "needs");
  const place = { scopeId: project.idOf(content), threadId: content.openRegisterThread("requirements", "Reword D1.") };
  const before = content.versionOf(d1)!;
  content.writeItems([{ type: "change", item: d1, content: { ...content.storedIndex.get(d1)!.item.content, outcome: "to sign every stage in order" } }]);
  desk.noteWork(place, { kind: "spec owner" }, null, [{ itemId: d1, kind: "user-story", before, after: content.versionOf(d1)! }]);
  const coverage = content.coverageUnits("needs").find(({ itemId }) => itemId === b)!.unitId;
  /** Change user story D2 as the spec owner does outside any thread. */
  const changeD2 = () => content.writeItems([{ type: "change", item: d2, content: { ...content.storedIndex.get(d2)!.item.content, outcome: "to see the order of every stage" } }]);
  return { desk, d2, place, coverage, changeD2 };
}

describe("a change of the spec owner's to an item a held coverage rests on", () => {
  it("joins the cascade that holds the coverage, though no cascade holds the changed item", () => {
    const { desk, d2, place, coverage, changeD2 } = heldCoverage();
    assert.equal(desk.live().holdOfUnit(coverage)?.cascade.place.threadId, place.threadId);
    assert.equal(desk.live().holdOfUnit(d2), null);
    const before = desk.snapshot();
    changeD2();
    assert.deepEqual(keys(desk.specOwnerJoins(before)), [[place.threadId, [d2]]]);
    desk.joinSpecOwnerChanges(before);
    // D2 is now one of the cascade's changes, so its hold holds D2 with the coverage.
    const hold = desk.live().holdOf(place.threadId)!;
    assert.ok(hold.items.has(d2));
    assert.ok(hold.units.has(coverage));
  });
});
