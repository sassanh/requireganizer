import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AgentId } from "../modules/agents/record";
import { type MadeChange, threadKey } from "../modules/cascades";
import { ProjectCascades } from "../modules/cascades/holds";
import type { CascadesRecord } from "../modules/cascades/record";
import { exportedDelegation } from "../modules/delegation";
import { whyCannotTake } from "../modules/delegation/availability";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { newId } from "../shared/utilities";

type Content = ReturnType<typeof createProjectStore>["listedModules"][number]["content"];

function signAll(content: Content, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

const AT = "2026-12-15T00:00:00.000Z";

/**
 * A project whose Lending module has a signed purpose, capability A, feature
 * B under A and feature C under A depending on B, and two open threads on
 * its features, with the record of their cascades, which starts empty.
 */
function chain() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const lending = project.listedModules[0]!;
  const content = lending.content;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const b = newId();
  const c = newId();
  content.writeItems([
    { type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: c, register: "features-and-target-users", kind: "feature", content: { name: "Undo", description: "Stages undone.", capability: [a] }, references: [], dependencies: [b] },
  ]);
  signAll(content, "features-and-target-users");
  const first = content.openRegisterThread("features-and-target-users", "Rename the capability.");
  const second = content.openRegisterThread("features-and-target-users", "Describe Undo better.");
  const scopeId = project.idOf(content);
  let record: CascadesRecord = {};
  const cascades = new ProjectCascades(project, () => record);
  /** Change `itemId` as `change` does, recording the change in the cascade of `threadId`. */
  const changeFor = (threadId: string, itemId: string, change: () => void) => {
    const before = content.versionOf(itemId)!;
    change();
    const made: MadeChange = { itemId, kind: content.storedIndex.get(itemId)!.item.kind, before, after: content.versionOf(itemId)! };
    const key = threadKey({ scopeId, threadId });
    const kept = record[key] ?? { writes: [], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };
    record = { ...record, [key]: { ...kept, writes: [...kept.writes, { by: { kind: "spec owner" }, at: AT, messageId: null, changes: [made] }] } };
  };
  return { content, a, b, c, first, second, scopeId, cascades, changeFor, key: (threadId: string) => threadKey({ scopeId, threadId }) };
}

describe("holds", () => {
  it("hold what rests on an unsigned change, and an item put out of date with what rests on it until that item is signed again", () => {
    const { content, a, b, c, first, cascades, changeFor } = chain();
    changeFor(first, a, () => content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]));
    assert.deepEqual([...cascades.holdOf(first)!.items].sort(), [a, b, c].sort());
    signAll(content, "capabilities");
    // A is signed: B and C, out of date, are held, C resting on B too.
    assert.deepEqual([...cascades.holdOf(first)!.items].sort(), [b, c].sort());
    signAll(content, "features-and-target-users");
    // Both are signed again: nothing is held.
    assert.deepEqual([...(cascades.holdOf(first)?.items ?? [])], []);
  });

  it("find that two cascades would hold the same items only once both hold them", () => {
    const { content, a, c, first, second, cascades, changeFor, key } = chain();
    changeFor(first, a, () => content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]));
    assert.equal(cascades.overlapsNow().size, 0);
    const found = [...cascades.overlaps(new Map([[key(second), [c]]]), new Set([key(second)])).values()];
    assert.equal(found.length, 1);
    assert.deepEqual([...found[0]!.keys].sort(), [key(first), key(second)].sort());
    assert.ok(found[0]!.units.includes(c));
  });

  it("keep holding a changed item that a change being tried sets to another version", () => {
    const { content, a, first, second, cascades, changeFor, key } = chain();
    changeFor(first, a, () => content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]));
    const before = cascades.holds();
    content.writeItems([{ type: "change", item: a, content: { name: "Steps", description: "Staged workflow." } }]);
    // Set to another version, the item no longer counts as the first cascade's change; the cascades as they were still hold it.
    assert.equal(cascades.overlaps(new Map([[key(second), [a]]]), new Set([key(second)])).size, 0);
    const found = [...cascades.overlaps(new Map([[key(second), [a]]]), new Set([key(second)]), before).values()];
    assert.equal(found.length, 1);
    assert.ok(found[0]!.units.includes(a));
    // Set back to the version its signature covers, it still counts as the first cascade's unsigned change.
    content.writeItems([{ type: "change", item: a, content: { name: "Staging", description: "Staged workflow." } }]);
    assert.equal(cascades.overlaps(new Map([[key(second), [a]]]), new Set([key(second)]), before).size, 1);
  });

  it("count an item as put out of date by a cascade only while its signature is out of date through that cascade's change", () => {
    const { content, a, b, first, second, cascades, changeFor, key } = chain();
    changeFor(first, a, () => content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]));
    signAll(content, "capabilities");
    signAll(content, "features-and-target-users");
    assert.equal(cascades.holdOf(first), null);
    // A change of B made since does not put it out of date through the first cascade's change.
    content.writeItems([{ type: "change", item: b, content: { name: "Ordering", description: "Stages in order.", capability: [a] } }]);
    assert.equal(cascades.overlaps(new Map([[key(second), [b]]]), new Set([key(second)])).size, 0);
  });
});

describe("thread workers", () => {
  const agent = { id: "writer" as AgentId, kind: "coding" as const, name: "Writer", archived: false };
  const thread = { scopeId: "s", threadId: "t1" };
  const context = (forWork: boolean, at: typeof thread | null) => ({
    closed: null,
    thread: at,
    startedIn: {},
    forWork,
    workingOn: { writer: { ...thread, label: "Rename" } },
  });

  it("keep an agent from taking a second thread for work, but not for a review or its own thread", () => {
    assert.match(String(whyCannotTake(agent as never, context(true, { scopeId: "s", threadId: "t2" }) as never) ?? ""), /works on “Rename”/);
    assert.match(String(whyCannotTake(agent as never, context(true, null) as never) ?? ""), /works on “Rename”/);
    assert.equal(whyCannotTake(agent as never, context(true, thread) as never), null);
    assert.equal(whyCannotTake(agent as never, context(false, { scopeId: "s", threadId: "t2" }) as never), null);
  });

  it("are kept with the threads an export holds", () => {
    const kept = exportedDelegation({ waits: [], assignments: [], failures: {}, scopeAgents: {}, writers: [], startedIn: {}, workers: { [threadKey(thread)]: ["writer", "writer"], [threadKey({ scopeId: "s", threadId: "gone" })]: ["writer"] } }, [thread]);
    assert.deepEqual(kept?.workers, { [threadKey(thread)]: ["writer"] });
  });
});
