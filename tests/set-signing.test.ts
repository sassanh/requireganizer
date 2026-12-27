import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { observable } from "mobx";

import { proposalCandidates } from "../modules/cascades/cascade";
import { CascadesDesk } from "../modules/cascades/desk";
import { ProjectCascades } from "../modules/cascades/holds";
import { type CascadesRecord, storedCascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import { coverageUnitId, oneActGroups, signableInOneAct, unitRestsOn } from "../modules/workflow";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";

function itemOf(store: Store, register: string, code: string): string {
  const id = store.itemsOf(register).find(({ id: candidate }) => store.codeOf(candidate) === code)?.id;
  assert.ok(id != null, `${code} exists`);
  return id;
}

function signAll(store: Store, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of store.registerUnits(register)) {
      if (store.signable(unit.unitId)) store.sign(unit.unitId, store.signingCovers(unit.unitId)!);
    }
  }
}

/**
 * A module whose stages up to Needs are signed, and three requirements on
 * its user story, each depending on the one before, written for an open
 * thread on Requirements and not signed: its cascade holds them.
 */
function chainInCascade({ needsOpen = false, changedFirstOnly = false, desk = null }: { needsOpen?: boolean; changedFirstOnly?: boolean; desk?: { project: ProjectStore | null; desk: CascadesDesk } | null } = {}) {
  const record = observable.box<CascadesRecord>({}, { deep: false });
  const project = createProjectStore(blankProjectState(), [LEGACY_MODULE_ID], { threadRules: desk == null ? (live) => new ProjectCascades(live, () => record.get()) : desk.desk.cascadesOf });
  if (desk != null) desk.project = project;
  const store = project.allScopes.find((scope) => scope.workflow.isRegister("requirements"))!;
  store.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(store, "module-overview");
  store.writeItems([{ type: "add", id: newId(), register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(store, "capabilities");
  const capability = itemOf(store, "capabilities", "CAP-01");
  store.writeItems([
    { type: "add", id: newId(), register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [capability] }, references: [], dependencies: [] },
    { type: "add", id: newId(), register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll(store, "features-and-target-users");
  const feature = itemOf(store, "features-and-target-users", "FEA-01");
  const targetUser = itemOf(store, "features-and-target-users", "USR-01");
  store.writeItems([
    { type: "add", id: newId(), register: "needs", kind: "user-story", content: { targetUsers: [targetUser], outcome: "to sign stages in order", reason: "work rests on settled work" }, references: [feature], dependencies: [] },
  ]);
  signAll(store, "needs");
  const story = itemOf(store, "needs", "US-01");
  const threadId = store.openRegisterThread("requirements", "Write the requirements.");
  // An unsigned story keeps Needs from being complete, which closes Requirements by the stage rule to what no cascade holds.
  if (needsOpen) {
    store.writeItems([
      { type: "add", id: newId(), register: "needs", kind: "user-story", content: { targetUsers: [targetUser], outcome: "to see what waits", reason: "nothing is missed" }, references: [feature], dependencies: [] },
    ]);
  }
  const ids = [newId(), newId(), newId()];
  store.writeItems(
    ids.map((id, index) => ({
      type: "add" as const,
      id,
      register: "requirements",
      kind: "requirement",
      content: { obligation: `do step ${index + 1}.`, type: "functional" },
      references: [story],
      dependencies: index === 0 ? [] : [ids[index - 1]!],
    })),
    null,
    threadId,
  );
  const scopeId = project.idOf(store);
  const kept: CascadesRecord = {
    [`${scopeId}/${threadId}`]: {
      writes: [{ by: { kind: "spec owner" }, at: new Date().toISOString(), messageId: null, changes: (changedFirstOnly ? ids.slice(0, 1) : ids).map((itemId) => ({ itemId, kind: "requirement", before: null, after: store.versionOf(itemId)! })) }],
      notes: [],
      reviewsAsked: [],
      reviewAnswers: [],
      parkRequests: [],
      doneMarks: [],
    },
  };
  record.set(kept);
  desk?.desk.load(storedCascadesRecord(kept));
  return { store, ids, threadId, scopeId, coverage: coverageUnitId("requirements", story) };
}

/** Units as one proposal of an agent names them. */
function inOneProposal<Unit>(units: readonly Unit[]) {
  const basis = { proposal: newId(), agentId: newId() };
  return units.map((unit) => ({ ...unit, basis }));
}

describe("signing a set", () => {
  it("takes a chain of units resting on each other into one act, each after what it rests on", () => {
    const { store, ids, coverage } = chainInCascade();
    const [first, second, third] = ids as [string, string, string];
    // As things are, only the first requirement can be signed: the others rest on unsigned ones.
    assert.deepEqual([first, second, third, coverage].map((unitId) => store.signableInSet(unitId)), [true, false, false, false]);
    const units = [coverage, third, second, first].map((unitId) => ({ unitId }));
    const act = signableInOneAct(
      units,
      ({ unitId }, signedFirst) => store.signableInSet(unitId, signedFirst),
      ({ unitId }) => unitRestsOn(store, unitId),
    );
    assert.deepEqual(
      act.map(({ unitId }) => unitId),
      [first, second, third, coverage],
    );
  });

  it("signs the whole chain in one act, whatever order the set names it in", () => {
    const { store, ids, coverage } = chainInCascade();
    const units = [coverage, ...[...ids].reverse()].map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }));
    const outcome = store.signSet(inOneProposal(units));
    assert.deepEqual(outcome.unsigned, []);
    assert.deepEqual(new Set(outcome.signed), new Set([...ids, coverage]));
    assert.equal(store.registerComplete("requirements"), true);
  });

  it("signs in the same act a coverage the chain left unsigned, though its stage is closed, since the cascade holds it until it is signed", () => {
    const { store, ids, coverage } = chainInCascade({ needsOpen: true });
    const units = [coverage, ...ids].map((unitId) => ({ unitId }));
    const act = signableInOneAct(
      units,
      ({ unitId }, signedFirst) => store.signableInSet(unitId, signedFirst),
      ({ unitId }) => unitRestsOn(store, unitId),
    );
    assert.deepEqual(
      act.map(({ unitId }) => unitId),
      [...ids, coverage],
    );
    const outcome = store.signSet(inOneProposal([coverage, ...ids].map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }))));
    assert.deepEqual(outcome.signed, [...ids, coverage]);
    assert.deepEqual(outcome.unsigned, []);
  });

  it("leaves out an item that signing what it rests on releases into a stage still closed", () => {
    // Only the first requirement is a change of the cascade: the others are held because they rest on it.
    const { store, ids } = chainInCascade({ needsOpen: true, changedFirstOnly: true });
    const units = ids.map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }));
    const act = signableInOneAct(
      units,
      ({ unitId }, signedFirst) => store.signableInSet(unitId, signedFirst),
      ({ unitId }) => unitRestsOn(store, unitId),
    );
    assert.deepEqual(
      act.map(({ unitId }) => unitId),
      ids.slice(0, 1),
    );
    const outcome = store.signSet(inOneProposal(units));
    assert.deepEqual(outcome.signed, ids.slice(0, 1));
  });

  it("leaves unsigned what rests on a unit the set does not sign", () => {
    const { store, ids } = chainInCascade();
    const units = ids.slice(1).map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }));
    const outcome = store.signSet(inOneProposal(units));
    assert.deepEqual(outcome.signed, []);
    assert.deepEqual(
      outcome.unsigned.map(({ reason }) => reason),
      ["not-signable", "not-signable"],
    );
  });

  it("proposes only what one act can sign of the units checked, leaving out what rests on a unit with a choice", () => {
    const { store, ids, coverage } = chainInCascade();
    const [first, second, third] = ids as [string, string, string];
    const checked = [coverage, third, second, first].map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }));
    const answer = { messageId: "m1", agentId: "agent" as never, at: "", checked, left: [] };
    const choice = { id: "n1", agentId: "agent" as never, at: "", messageId: "m1", body: { kind: "choice" as const, itemId: second, revision: "r", choice: "which way" }, closed: null as { how: "withdrawn"; at: string; messageId: string } | null };
    const thread = { messages: [{ id: "m1" }] as never, resolution: null };
    const proposed = (notes: (typeof choice)[], touched: string[] = []) => {
      const candidates = proposalCandidates(
        (unitId) => store.signingCovers(unitId),
        thread,
        { reviewAnswers: [{ ...answer, checked: checked.map((unit) => (touched.includes(unit.unitId) ? { ...unit, touched: true as const } : unit)) }], notes },
      );
      return signableInOneAct(candidates, ({ unitId }, signedFirst) => store.signableInSet(unitId, signedFirst), ({ unitId }) => unitRestsOn(store, unitId)).map(({ unitId }) => unitId);
    };
    assert.deepEqual(proposed([]), [first, second, third, coverage]);
    // A choice on the second leaves it out, and with it what rests on it.
    assert.deepEqual(proposed([choice]), [first]);
    // Once the choice is withdrawn, they come back.
    assert.deepEqual(proposed([{ ...choice, closed: { how: "withdrawn", at: "", messageId: "m1" } }]), [first, second, third, coverage]);
    // A unit the agent's own changes touched is not proposed, nor what rests on it.
    assert.deepEqual(proposed([], [first]), []);
  });

  it("marks a unit left out because it rests on a unit with a choice as waiting on that unit", () => {
    const holder: { project: ProjectStore | null; desk: CascadesDesk } = { project: null, desk: null as never };
    holder.desk = new CascadesDesk(() => holder.project, () => {});
    const { store, ids, coverage, scopeId, threadId } = chainInCascade({ desk: holder });
    const [first, second, third] = ids as [string, string, string];
    const messageId = store.threads.find(({ id }) => id === threadId)!.messages[0]!.id;
    const checked = [first, second, third, coverage].map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! }));
    const key = `${scopeId}/${threadId}`;
    const cascade = holder.desk.kept[key]!;
    const choice = { id: newId(), agentId: "agent" as never, at: new Date().toISOString(), messageId, body: { kind: "choice" as const, itemId: second, revision: store.signingCovers(second)!, choice: "which way" }, closed: null };
    holder.desk.load(storedCascadesRecord({ [key]: { ...cascade, reviewAnswers: [{ messageId, agentId: "agent" as never, at: new Date().toISOString(), checked, left: [] }], notes: [choice] } }));
    const place = { scopeId, threadId };
    assert.deepEqual(holder.desk.proposed(place).map(({ unitId }) => unitId), [first]);
    assert.deepEqual(holder.desk.waiting(place), [
      { unitId: third, on: [second] },
      { unitId: coverage, on: [second] },
    ]);
  });

  it("takes units resting on each other in a cycle together, after what they rest on and before what rests on them", () => {
    // b and c rest on each other and b on a; d rests on c; e rests on f, which can never be signed; g rests on nothing.
    const restsOn: Record<string, string[]> = { a: [], b: ["a", "c"], c: ["b"], d: ["c"], e: ["f"], f: [], g: [] };
    const units = ["d", "e", "c", "g", "b", "f", "a"].map((unitId) => ({ unitId }));
    const groups = oneActGroups(
      units,
      ({ unitId }, signedFirst) => unitId !== "f" && restsOn[unitId]!.every((id) => signedFirst.has(id)),
      ({ unitId }) => restsOn[unitId]!,
    );
    assert.deepEqual(
      groups.map((group) => group.map(({ unitId }) => unitId)),
      [["g"], ["a"], ["c", "b"], ["d"]],
    );
  });

  it("takes no unit of a cycle that rests on a unit the act cannot sign, nor what rests on it", () => {
    const restsOn: Record<string, string[]> = { a: ["b", "x"], b: ["a"], c: ["b"], x: [] };
    const units = ["a", "b", "c", "x"].map((unitId) => ({ unitId }));
    const groups = oneActGroups(
      units,
      ({ unitId }, signedFirst) => unitId !== "x" && restsOn[unitId]!.every((id) => signedFirst.has(id)),
      ({ unitId }) => restsOn[unitId]!,
    );
    assert.deepEqual(groups, []);
  });
});
