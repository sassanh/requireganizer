import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parkedChangesOf } from "../modules/cascades";
import { parkedAnnotation } from "../modules/cascades/cascade";
import { blankProjectState, createProjectStore, PRODUCT_LEVEL_ID } from "../modules/modules";
import { historyUpdates } from "../modules/modules/itemHistory";
import { buildExport, DEFAULT_EXPORT_OPTIONS, readExport, SPEC_ONLY_EXPORT_OPTIONS } from "../modules/storage";
import { revisionOf } from "../modules/workflow";
import { pagePatches, withoutItemHistory } from "../shared/project-host/withoutItemHistory";
import { newId } from "../shared/utilities";

type Project = ReturnType<typeof createProjectStore>;
type Content = Project["listedModules"][number]["content"];

const T1 = "2026-12-16T01:00:00.000Z";
const T2 = "2026-12-16T02:00:00.000Z";
const T3 = "2026-12-16T03:00:00.000Z";

/** Run `change` on the project and record item history for it at `at`, as a session does for every change to items. */
function recorded(project: Project, at: string, change: () => void): void {
  const before = project.state;
  change();
  project.recordItemHistory(before, at);
}

function signAll(content: Content, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/** A project with modules, Lending's purpose added at T1. */
function lendingWithPurpose() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const content = project.listedModules[0]!.content;
  const purpose = newId();
  recorded(project, T1, () => content.writeItems([{ type: "add", id: purpose, register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]));
  const item = () => content.storedIndex.get(purpose)!.item;
  return { project, content, purpose, item };
}

describe("item history", () => {
  it("keeps when an item was added, each version with its time, and each signature on the version it signed", () => {
    const { project, content, item } = lendingWithPurpose();
    assert.equal(item().addedAt, T1);
    assert.deepEqual(item().history.map(({ at }) => at), [T1]);
    recorded(project, T2, () => signAll(content, "module-overview"));
    assert.equal(item().history.length, 1);
    assert.equal(item().history[0]!.signatures.length, 1);
    assert.deepEqual(item().history[0]!.signatures[0]!.signer, item().signature!.signer);
    recorded(project, T3, () => content.writeItems([{ type: "change", item: item().id, content: { text: "Owners get a spec they trust." } }]));
    assert.deepEqual(item().history.map(({ at }) => at), [T1, T3]);
    assert.deepEqual(item().history.map(({ signatures }) => signatures.length), [1, 0]);
    assert.equal(item().addedAt, T1);
    assert.equal(revisionOf(item().history[1]!.version), revisionOf({ ...item().history[1]!.version, content: item().content }));
  });

  it("keeps nothing new for a change that leaves an item as it was", () => {
    const { project, content, item } = lendingWithPurpose();
    const before = item().history;
    recorded(project, T2, () => content.openRegisterThread("module-overview", "Is the purpose right?"));
    assert.equal(item().history, before);
  });

  it("first keeps the version an item had before, of no known time, when it has no history yet", () => {
    const { project, content, item } = lendingWithPurpose();
    // As an import with no history leaves it.
    const bare = createProjectStore(withoutItemHistory(project.state), []);
    const bareContent = bare.listedModules[0]!.content;
    recorded(bare, T2, () => bareContent.writeItems([{ type: "change", item: item().id, content: { text: "Changed." } }]));
    const changed = bareContent.storedIndex.get(item().id)!.item;
    assert.deepEqual(changed.history.map(({ at }) => at), [null, T2]);
    assert.equal(changed.addedAt, T1);
    assert.ok(content);
  });

  it("carries an item's history and added time with it to another scope", () => {
    const { project, content } = lendingWithPurpose();
    const thing = newId();
    recorded(project, T1, () => content.writeItems([{ type: "add", id: thing, register: "domain-model", kind: "thing", content: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "Money lent." }, references: [], dependencies: [] }]));
    recorded(project, T2, () => content.moveItems([thing], { scope: PRODUCT_LEVEL_ID, register: "domain-model" }));
    const moved = project.productLevel.storedIndex.get(thing)!.item;
    assert.equal(moved.addedAt, T1);
    assert.deepEqual(moved.history.map(({ at }) => at), [T1, T2]);
    assert.deepEqual(moved.history.map(({ version }) => version.scope), [project.idOf(content), PRODUCT_LEVEL_ID]);
  });
});

describe("item history of parked items", () => {
  it("goes with an item a parked change took out, and comes back with it", () => {
    const { project, content, purpose, item } = lendingWithPurpose();
    recorded(project, T2, () => content.writeItems([{ type: "change", item: purpose, content: { text: "Changed." } }]));
    const history = { addedAt: item().addedAt, versions: item().history };
    const version = content.versionOf(purpose)!;
    const { key, value } = parkedAnnotation([{ itemId: purpose, kind: "purpose", before: null, after: version, history }]);
    const kept = parkedChangesOf({ annotations: { [key]: JSON.parse(JSON.stringify(value)) } })!;
    assert.deepEqual(kept[0]!.history, history);
    recorded(project, T3, () => content.returnItems([{ scope: content, entry: { id: purpose, kind: "purpose", register: "module-overview", version: null } }]));
    assert.equal(content.storedIndex.get(purpose), undefined);
    recorded(project, T3, () => content.returnItems([{ scope: content, entry: { id: purpose, kind: "purpose", register: "module-overview", version, history: kept[0]!.history } }]));
    assert.equal(item().addedAt, T1);
    assert.deepEqual(item().history.map(({ at }) => at), [T1, T2]);
  });
});

describe("the page's copy of items", () => {
  it("holds no kept versions, from the store's image or its patches", () => {
    const { project, item } = lendingWithPurpose();
    const image = withoutItemHistory(project.state);
    const shown = image.modules[0]!.content.registers["module-overview"]!.items[0]!;
    assert.deepEqual(shown.history, []);
    assert.equal(shown.addedAt, T1);
    assert.ok(item().history.length > 0);
    const patches = pagePatches([
      { op: "replace", path: "/modules/0/content/registers/module-overview/items/0/history", value: [] },
      { op: "add", path: "/modules/0/content/registers/module-overview/items/0/history/1", value: {} },
      { op: "replace", path: "/modules/0/content/registers/module-overview/items/0/addedAt", value: T2 },
      { op: "add", path: "/modules/0/content/registers/module-overview/items/1", value: { ...item() } },
    ]);
    assert.equal(patches.length, 2);
    assert.equal(patches[0]!.value, T2);
    assert.deepEqual((patches[1]!.value as { history: unknown[] }).history, []);
  });
});

describe("exports of item history", () => {
  it("hold history with its times, without them, or not at all", () => {
    const { project, content } = lendingWithPurpose();
    recorded(project, T2, () => signAll(content, "module-overview"));
    const itemIn = (text: string) => readExport(JSON.parse(text)).state.modules[0]!.content.registers["module-overview"]!.items[0]!;
    const all = itemIn(buildExport(project.state, DEFAULT_EXPORT_OPTIONS));
    assert.equal(all.addedAt, T1);
    assert.deepEqual(all.history.map(({ at }) => at), [T1]);
    assert.equal(all.history[0]!.signatures[0]!.at != null, true);
    const timeless = itemIn(buildExport(project.state, { ...DEFAULT_EXPORT_OPTIONS, history: "without times" }));
    assert.equal(timeless.addedAt, null);
    assert.deepEqual(timeless.history.map(({ at }) => at), [null]);
    assert.ok(timeless.history[0]!.signatures.every(({ at }) => at == null));
    const none = itemIn(buildExport(project.state, { ...DEFAULT_EXPORT_OPTIONS, history: "none" }));
    assert.equal(none.addedAt, null);
    assert.deepEqual(none.history, []);
  });

  it("leave out signatures for the spec alone, and an import reads every item as signed", () => {
    const { project, content, item } = lendingWithPurpose();
    recorded(project, T2, () => signAll(content, "module-overview"));
    recorded(project, T3, () => content.writeItems([{ type: "change", item: item().id, content: { text: "Owners get a spec they trust." } }]));
    const text = buildExport(project.state, SPEC_ONLY_EXPORT_OPTIONS);
    assert.ok(!text.includes(T1) && !text.includes(T2) && !text.includes(T3));
    const file = JSON.parse(text);
    assert.equal(file.signatures, "none");
    const read = readExport(file).state;
    const imported = createProjectStore(read, []);
    const importedContent = imported.listedModules[0]!.content;
    const importedItem = importedContent.storedIndex.get(item().id)!.item;
    assert.deepEqual(importedItem.content, { text: "Owners get a spec they trust." });
    assert.ok(importedItem.signature != null);
    assert.equal(importedItem.signature.covers, revisionOf({ scope: imported.idOf(importedContent), content: importedItem.content, references: importedItem.references, dependencies: importedItem.dependencies, removed: importedItem.removed }));
    for (const unit of importedContent.registerUnits("module-overview")) assert.equal(importedContent.signable(unit.unitId), false);
  });

  it("can hold the spec as last signed, leaving out what was never signed", () => {
    const { project, content, item } = lendingWithPurpose();
    recorded(project, T2, () => signAll(content, "module-overview"));
    const capability = newId();
    recorded(project, T3, () => content.writeItems([{ type: "add", id: capability, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged work." }, references: [], dependencies: [] }]));
    recorded(project, T3, () => content.writeItems([{ type: "change", item: item().id, content: { text: "Owners get a spec they trust." } }]));
    const read = readExport(JSON.parse(buildExport(project.state, { ...SPEC_ONLY_EXPORT_OPTIONS, unsignedChanges: "last signed" }))).state;
    const registers = read.modules[0]!.content.registers;
    assert.deepEqual(registers["module-overview"]!.items[0]!.content, { text: "Owners get a trusted spec." });
    assert.ok(registers["module-overview"]!.items[0]!.signature != null);
    assert.deepEqual(registers["capabilities"]?.items ?? [], []);
  });
});
