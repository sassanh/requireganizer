import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { observable, runInAction } from "mobx";

import { type MadeChange, threadKey } from "../modules/cascades";
import { ProjectCascades } from "../modules/cascades/holds";
import type { CascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { unitRestsOn } from "../modules/workflow";
import { newId } from "../shared/utilities";

type Content = ReturnType<typeof createProjectStore>["listedModules"][number]["content"];

const AT = "2026-12-19T00:00:00.000Z";

function signAll(content: Content, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/**
 * A project whose Lending module has a signed capability A and features B,
 * C and D under A, C and D depending on B, and one thread whose cascade
 * changes B and removes C, the project's thread rules being its cascades.
 */
function removalResting() {
  const record = observable.box<CascadesRecord>({}, { deep: false });
  const project = createProjectStore(blankProjectState(), [], { threadRules: (store) => new ProjectCascades(store, () => record.get()) });
  project.enableModules("Lending");
  const content = project.listedModules[0]!.content;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const [b, c, d] = [newId(), newId(), newId()];
  content.writeItems([
    { type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: c, register: "features-and-target-users", kind: "feature", content: { name: "Undo", description: "Stages undone.", capability: [a] }, references: [], dependencies: [b] },
    { type: "add", id: d, register: "features-and-target-users", kind: "feature", content: { name: "Redo", description: "Stages redone.", capability: [a] }, references: [], dependencies: [b] },
  ]);
  signAll(content, "features-and-target-users");
  const thread = content.openRegisterThread("features-and-target-users", "Reword Order and drop Undo.");
  const key = threadKey({ scopeId: project.idOf(content), threadId: thread });
  const changes: MadeChange[] = [];
  const change = (itemId: string, write: () => void) => {
    const before = content.versionOf(itemId)!;
    write();
    changes.push({ itemId, kind: content.storedIndex.get(itemId)!.item.kind, before, after: content.versionOf(itemId)! });
    runInAction(() => record.set({ [key]: { writes: [{ by: { kind: "spec owner" }, at: AT, messageId: null, changes: [...changes] }], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] } }));
  };
  change(b, () => content.writeItems([{ type: "change", item: b, content: { name: "Order", description: "Stages in their order.", capability: [a] } }]));
  change(c, () => content.writeItems([{ type: "remove", item: c }]));
  return { content, a, b, c, d };
}

describe("a removal", () => {
  it("rests on nothing, and is signable while what the removed item links to is not signed", () => {
    const { content, a, b, c, d } = removalResting();
    assert.deepEqual(unitRestsOn(content, c), []);
    assert.deepEqual(unitRestsOn(content, d).sort(), [a, b].sort());
    assert.equal(content.signable(b), true);
    assert.equal(content.signable(c), true);
    // D is not removed: it still waits for B's change to be signed.
    assert.equal(content.signable(d), false);
  });

  it("leaves its register once signed, before what it linked to is signed", () => {
    const { content, b, c } = removalResting();
    content.sign(c, content.signingCovers(c)!);
    assert.equal(content.itemState(c), null);
    assert.equal(content.signable(b), true);
  });
});
