import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { type ItemSetTo, type MadeChange, type ThreadPlace } from "../modules/cascades";
import { CascadesHost } from "../modules/cascades/host";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { coverageUnitId, impactUnitId, type ItemVersion } from "../modules/workflow";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";

const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

type Change = Parameters<Store["writeItems"]>[0][number];

const story = (id: string, outcome: string, targetUser: string, feature: string): Change => ({ type: "add", id, register: "needs", kind: "user-story", content: { targetUsers: [targetUser], outcome, reason: "work rests on settled work" }, references: [feature], dependencies: [] });
const requirement = (id: string, obligation: string, references: string[]): Change => ({ type: "add", id, register: "requirements", kind: "requirement", content: { obligation, type: "functional" }, references, dependencies: [] });

/**
 * A module signed up to Requirements: user stories S and T, requirements R1
 * and R2 on S, and R3 on T; and two open threads on Acceptance Criteria, which is
 * open, where they keep no stage written here closed, whose cascades start empty.
 */
function spec() {
  let project: ProjectStore | null = null;
  const session = {
    getSnapshot: () => ({ status: "ready", store: project, activeProject: { id: "p" } }),
    provideThreadRules: () => {},
    keepBeside: () => {},
    change: (_kind: string, change: () => unknown) => change(),
  };
  const host = new CascadesHost(session as unknown as ProjectSession, () => {});
  project = createProjectStore(blankProjectState(), [LEGACY_MODULE_ID], { threadRules: host.desk.cascadesOf });
  const store = project.allScopes.find((scope) => scope.workflow.isRegister("requirements"))!;
  const sign = (...unitIds: string[]) => {
    for (const unitId of unitIds) {
      assert.equal(store.signable(unitId), true, `${unitId} is signable`);
      store.sign(unitId, store.signingCovers(unitId)!);
    }
  };
  const signAll = (register: string) => {
    for (let round = 0; round < 5; round += 1) for (const { unitId } of store.registerUnits(register)) if (store.signable(unitId)) store.sign(unitId, store.signingCovers(unitId)!);
  };
  const [capability, feature, targetUser, s, t, r1, r2, r3] = Array.from({ length: 8 }, () => newId()) as [string, string, string, string, string, string, string, string];
  store.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll("module-overview");
  store.writeItems([{ type: "add", id: capability, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll("capabilities");
  store.writeItems([
    { type: "add", id: feature, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [capability] }, references: [], dependencies: [] },
    { type: "add", id: targetUser, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll("features-and-target-users");
  store.writeItems([story(s, "to sign stages in order", targetUser, feature), story(t, "to see what waits", targetUser, feature)]);
  signAll("needs");
  store.writeItems([requirement(r1, "sign a stage.", [s]), requirement(r2, "refuse a closed stage.", [s]), requirement(r3, "show what waits.", [t])]);
  signAll("requirements");
  assert.equal(store.registerComplete("requirements"), true);
  const scopeId = project.idOf(store);
  const first: ThreadPlace = { scopeId, threadId: store.openRegisterThread("acceptance-criteria", "First.") };
  const second: ThreadPlace = { scopeId, threadId: store.openRegisterThread("acceptance-criteria", "Second.") };
  /** Make changes for a thread, joining its cascade, whether or not another cascade's Hold refuses them. */
  const write = (place: ThreadPlace, ...changes: Change[]) => {
    const ids = changes.map((change) => (change.type === "add" ? change.id : change.item));
    const before = new Map(ids.map((id) => [id, store.versionOf(id)]));
    store.writeItems(changes, null, place.threadId);
    host.desk.noteWork(place, { kind: "spec owner" }, null, ids.map((itemId): MadeChange => ({ itemId, kind: store.storedIndex.get(itemId)!.item.kind, before: before.get(itemId) ?? null, after: store.versionOf(itemId)! })));
  };
  /** The threads that refuse setting an item to its version now with `patch`, for a thread. */
  const refusing = (place: ThreadPlace, itemId: string, patch: Partial<ItemVersion>) => host.effectOf(place, [{ itemId, kind: store.storedIndex.get(itemId)!.item.kind, version: { ...store.versionOf(itemId)!, ...patch } } satisfies ItemSetTo]).reached.map(({ threadId }) => threadId);
  const held = (place: ThreadPlace) => [...(host.desk.live().holdOf(place.threadId)?.units.keys() ?? [])];
  const says = (obligation: string) => ({ obligation, type: "functional" });
  return { host, live: () => host.desk.live(), store, sign, signAll, targetUser, feature, s, t, r1, r2, r3, first, second, write, refusing, held, says, coverage: (stage: string, itemId: string) => coverageUnitId(stage, itemId), impact: (stage: string, itemId: string) => impactUnitId(stage, itemId) };
}

describe("a coverage or an impact a cascade's change left without a signature that counts", () => {
  it("stays held once a new item is signed with nothing covering it, until the coverage is signed", () => {
    const { host, live, store, sign, targetUser, feature, first, write, held, coverage } = spec();
    const added = newId();
    write(first, story(added, "to undo a signature", targetUser, feature));
    sign(added);
    const own = coverage("requirements", added);
    const fromFeature = coverage("needs", feature);
    assert.deepEqual(new Set(held(first)), new Set([own, fromFeature]));
    assert.deepEqual(live().heldThrough(first.threadId).get(own), [added]);
    assert.equal(host.parkable(first), true);
    assert.equal(host.view().holds[own]?.threadId, first.threadId);
    // Acceptance Criteria stays closed to the thread's writes until the coverage in Requirements is signed.
    sign(fromFeature);
    assert.equal(live().closedToWrites(first.scopeId, first.threadId, "requirements"), null);
    assert.match(String(live().closedToWrites(first.scopeId, first.threadId, "acceptance-criteria")), /closed to this thread's writes/);
    assert.deepEqual(held(first), [own]);
    sign(own);
    assert.deepEqual(held(first), []);
    assert.equal(live().closedToWrites(first.scopeId, first.threadId, "acceptance-criteria"), null);
    assert.equal(store.unitState(own)?.signatureCounts, true);
  });

  it("stays held for the impact of a signed change", () => {
    const { live, store, sign, s, r1, r2, first, write, held, coverage, impact, feature } = spec();
    write(first, { type: "change", item: s, content: { ...store.storedIndex.get(s)!.item.content, outcome: "to sign every stage in order" } });
    sign(s);
    assert.deepEqual(new Set(held(first)), new Set([r1, r2, coverage("needs", feature), coverage("requirements", s), impact("requirements", s), coverage("acceptance-criteria", r1), coverage("acceptance-criteria", r2)]));
    // Its requirements are released once signed again, with the coverages that rest only on them.
    sign(r1, r2, coverage("needs", feature), coverage("requirements", s));
    assert.deepEqual(held(first), [impact("requirements", s)]);
    assert.deepEqual(live().heldThrough(first.threadId).get(impact("requirements", s)), [s]);
    sign(impact("requirements", s));
    assert.deepEqual(held(first), []);
  });

  it("is held when a requirement is removed or stops referencing a story, before and after that is signed", () => {
    for (const change of ["remove", "drop"] as const) {
      const { live, store, sign, s, t, r1, first, write, held, coverage } = spec();
      const left = coverage("requirements", s);
      write(first, change === "remove" ? { type: "remove", item: r1 } : { type: "change", item: r1, references: [t] });
      assert.ok(held(first).includes(left), change);
      sign(r1);
      assert.ok(held(first).includes(left), change);
      assert.ok(live().heldThrough(first.threadId).get(left)?.includes(r1), change);
      sign(left);
      assert.equal(held(first).includes(left), false, change);
      assert.equal(store.unitState(left)?.signatureCounts, true);
    }
  });

  it("refuses another thread's change of the same story's requirement until the coverage is signed or the first thread is parked, with nothing left unsigned to set aside", () => {
    const { host, store, sign, s, r1, r2, first, second, write, refusing, held, says, coverage } = spec();
    write(first, { type: "change", item: r1, content: says("sign a whole stage.") });
    sign(r1);
    const change = () => refusing(second, r2, { content: { ...store.versionOf(r2)!.content, obligation: "refuse every closed stage." } });
    assert.deepEqual(change(), [first.threadId]);
    // Parking it sets nothing aside, and only stops it holding.
    assert.equal(host.parkable(first), true);
    host.api.parkThreads([first]);
    assert.deepEqual(host.desk.parkedChanges(first), []);
    assert.deepEqual(held(first), []);
    assert.deepEqual(change(), []);
    // Unparked again, it holds the coverage as before; signed, the coverage holds nothing up.
    assert.deepEqual(host.api.unparkThread(first.scopeId, first.threadId), []);
    assert.deepEqual(change(), [first.threadId]);
    sign(coverage("requirements", s));
    assert.deepEqual(change(), []);
  });

  it("refuses unparking a thread while another holds the coverage its signed change left unsigned", () => {
    const { host, sign, r1, r2, first, second, write, says } = spec();
    write(first, { type: "change", item: r1, content: says("sign a whole stage.") });
    sign(r1);
    host.api.parkThreads([first]);
    write(second, { type: "change", item: r2, content: says("refuse every closed stage.") });
    assert.deepEqual(host.api.unparkThread(first.scopeId, first.threadId).map(({ threadId }) => threadId), [second.threadId]);
    assert.equal(host.desk.isParked(first), true);
  });

  it("does not come back to the cascade once signed, whatever another thread changes then", () => {
    const { live, sign, s, r1, r2, first, second, write, refusing, held, says, coverage } = spec();
    const both = coverage("requirements", s);
    write(first, { type: "change", item: r1, content: says("sign a whole stage.") });
    sign(r1, both, coverage("acceptance-criteria", r1));
    assert.deepEqual(held(first), []);
    assert.deepEqual(live().open(first.threadId)?.changed.map(({ itemId }) => itemId), [r1]);
    // Another requirement of the story, changed by another thread, leaves the coverage to that thread.
    assert.deepEqual(refusing(second, r2, { content: says("refuse every closed stage.") }), []);
    write(second, { type: "change", item: r2, content: says("refuse every closed stage.") });
    sign(r2);
    assert.deepEqual(held(first), []);
    assert.equal(live().holdOfUnit(both)?.cascade.thread.id, second.threadId);
    assert.equal(live().overlaps().size, 0);
    sign(both);
    // So does a change of the very item the first thread changed.
    assert.deepEqual(refusing(second, r1, { content: says("sign one stage.") }), []);
    write(second, { type: "change", item: r1, content: says("sign one stage.") });
    assert.deepEqual(held(first), []);
    assert.ok(held(second).includes(both));
    assert.equal(live().overlaps().size, 0);
  });

  it("takes the spec owner's change of what it rests on, or of what left it unsigned, into the cascade", () => {
    const { host, store, sign, s, t, r1, r2, first, write, says } = spec();
    write(first, { type: "change", item: r1, references: [t] });
    sign(r1);
    const changedBy = (action: () => void) => {
      const before = host.desk.snapshot();
      action();
      const joined = [...host.desk.specOwnerJoins(before).byThread.values()].map(({ place, changes }) => [place.threadId, changes.map(({ itemId }) => itemId)]);
      host.storeActionDone(before);
      return joined;
    };
    assert.deepEqual(changedBy(() => store.writeItems([{ type: "change", item: r2, content: says("refuse every closed stage.") }])), [[first.threadId, [r2]]]);
    assert.deepEqual(changedBy(() => store.writeItems([{ type: "change", item: r1, references: [s] }])), [[first.threadId, [r1]]]);
  });

  it("joins the spec owner's change of an item whose impact the cascade holds", () => {
    const { host, store, sign, signAll, s, first, write, held, impact } = spec();
    const outcome = (text: string) => ({ ...store.storedIndex.get(s)!.item.content, outcome: text });
    write(first, { type: "change", item: s, content: outcome("to sign every stage in order") });
    signAll("needs");
    sign(...held(first).filter((unitId) => unitId !== impact("requirements", s) && store.signable(unitId)));
    assert.ok(held(first).includes(impact("requirements", s)));
    const before = host.desk.snapshot();
    store.writeItems([{ type: "change", item: s, content: outcome("to sign each stage in order") }]);
    host.storeActionDone(before);
    assert.ok(held(first).includes(s));
    assert.ok(held(first).includes(impact("requirements", s)));
  });

  it("stays with one of two cascades that both left it unsigned, as before this could be refused, and each still works", () => {
    const { host, live, store, sign, s, r1, r2, r3, first, second, write, refusing, held, says, coverage } = spec();
    const both = coverage("requirements", s);
    write(first, { type: "change", item: r1, content: says("sign a whole stage.") });
    sign(r1);
    write(second, { type: "change", item: r2, content: says("refuse every closed stage.") });
    sign(r2);
    assert.equal(live().overlapsNow().size, 1);
    const holder = live().holdOfUnit(both)!.cascade.place;
    const other = holder.threadId === first.threadId ? second : first;
    assert.ok(held(holder).includes(both));
    assert.equal(held(other).includes(both), false);
    assert.equal(host.view().holds[both]?.threadId, holder.threadId);
    // Each thread can still write, park and unpark, and signing the coverage ends the overlap.
    assert.deepEqual(refusing(other, r3, { content: says("show all that waits.") }), []);
    host.api.parkThreads([holder]);
    assert.equal(live().holdOfUnit(both)?.cascade.thread.id, other.threadId);
    assert.deepEqual(host.api.unparkThread(holder.scopeId, holder.threadId).map(({ threadId }) => threadId), [other.threadId]);
    sign(both);
    assert.deepEqual(host.api.unparkThread(holder.scopeId, holder.threadId), []);
    assert.equal(live().overlapsNow().size, 0);
    assert.equal(store.unitState(both)?.signatureCounts, true);
  });
});

describe("two agents on one story's requirements", () => {
  it("are kept apart until the first's coverage is signed, and the first thread cannot be resolved before that", async () => {
    const session = new ProjectSession(new MemoryPersistenceAdapter());
    session.start();
    const host = new ProjectHost(session, noTemplates(), memorySessions());
    const page = new ProjectClient(() => linkInProcess(host));
    page.open();
    await settle();
    await page.selectProject((await page.createProject("P")).id, "P");
    page.delegation.setConfirmer(async (request) => [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)]);
    const agentNamed = async (name: string) => {
      const agent = new HostClient(() => linkInProcess(host, { store: false }));
      agent.open();
      agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
      await settle();
      const id = /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name })).text)?.[1] ?? assert.fail(`${name} got no id.`);
      await page.agents.answerLetIn(id, true);
      await settle();
      return (tool: string, args: object) => agent.agents.callAgentTool(tool, { agentId: id, ...args }).then(({ text }) => text);
    };
    const [bob, ann] = [await agentNamed("Bob"), await agentNamed("Ann")];
    const { scopes } = JSON.parse(await bob("get_workflow_state", {})) as { scopes: { id: string }[] };
    const scope = scopes.map(({ id }) => id).find((id) => page.getSnapshot().store.openableScope(id)?.workflow.isRegister("requirements"))!;
    const shown = () => page.getSnapshot().store.openableScope(scope)!;
    const signAll = async (register: string) => {
      for (let round = 0; round < 3; round += 1) {
        for (const { unitId } of [...shown().registerUnits(register)]) {
          if (!shown().signable(unitId)) continue;
          await Promise.resolve(shown().sign(unitId, shown().signingCovers(unitId)!));
          await settle();
        }
      }
    };
    const add = async (register: string, changes: Change[]) => {
      await Promise.resolve(shown().writeItems(changes));
      await settle();
      await signAll(register);
    };
    const [capability, feature, targetUser, s, r1, r2] = Array.from({ length: 6 }, () => newId()) as [string, string, string, string, string, string];
    await add("module-overview", [{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
    await add("capabilities", [{ type: "add", id: capability, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
    await add("features-and-target-users", [
      { type: "add", id: feature, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [capability] }, references: [], dependencies: [] },
      { type: "add", id: targetUser, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
    ]);
    await add("needs", [story(s, "to sign stages in order", targetUser, feature)]);
    await add("requirements", [requirement(r1, "sign a stage.", [s]), requirement(r2, "refuse a closed stage.", [s])]);

    const opened = async (agent: typeof bob, text: string) => /Opened thread (\S+)/.exec(await agent("open_thread", { scope, register: "requirements", text }))?.[1] ?? assert.fail("No thread opened.");
    const [bobs, anns] = [await opened(bob, "Reword the first."), await opened(ann, "Reword the second.")];
    const fingerprint = async (code: string) => (JSON.parse(await bob("get_items", { scope, register: "requirements" })) as { items: { code: string; fingerprint: string }[] }).items.find((item) => item.code === code)!.fingerprint;
    const codeOf = (id: string) => shown().codeOf(id)!;
    const reword = async (agent: typeof bob, thread: string, id: string, obligation: string) => agent("write_items", { scope, thread, changes: [{ action: "change", item: await fingerprint(codeOf(id)), fields: { obligation } }] });
    assert.match(await reword(bob, bobs, r1, "sign a whole stage."), /Changed/);
    await settle();
    await Promise.resolve(shown().sign(r1, shown().signingCovers(r1)!));
    await settle();

    // Bob's only change is signed; the coverage it left unsigned keeps Ann off the story and his thread open.
    await assert.rejects(reword(ann, anns, r2, "refuse every closed stage."), /This is refused and changes nothing: it would change, put out of date or build on what other open threads' cascades hold/);
    await assert.rejects(Promise.resolve(shown().resolveThread(bobs)), /still holds what is not signed: coverage of/);
    assert.match(await bob("get_thread", { threadId: bobs }), /"changed"/);

    await Promise.resolve(shown().sign(coverageUnitId("requirements", s), shown().signingCovers(coverageUnitId("requirements", s))!));
    await settle();
    const left = Object.entries(page.cascades.getView().holds).flatMap(([unitId, holder]) => (holder.threadId === bobs ? [unitId] : []));
    assert.deepEqual(left, [coverageUnitId("acceptance-criteria", r1)]);
    // Ann can write now, and the thread, still holding the coverage of a stage not started, resolves once that is signed.
    assert.match(await reword(ann, anns, r2, "refuse every closed stage."), /Changed/);
    await assert.rejects(Promise.resolve(shown().resolveThread(bobs)), /still holds what is not signed/);
    await Promise.resolve(shown().sign(left[0]!, shown().signingCovers(left[0]!)!));
    await settle();
    await Promise.resolve(shown().resolveThread(bobs));
    await settle();
    assert.notEqual(shown().threads.find(({ id }) => id === bobs)?.resolution, null);
  });
});
