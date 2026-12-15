import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { storedCascadesRecord } from "../modules/cascades";
import { parseCascadesRecord, parseStoredCascades } from "../modules/cascades/record";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID } from "../modules/modules";
import { type Address, addressOfBytes, PieceStore, type StoredItem, serializeProject } from "../modules/storage";
import { revisionOf } from "../modules/workflow";
import { newId } from "../shared/utilities";

type Content = ReturnType<typeof createProjectStore>["listedModules"][number]["content"];

function signAll(content: Content, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/** A project whose Lending module has a signed purpose, capability and feature, the feature resting on the capability. */
function signedProject() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules(LEGACY_MODULE_ID, "Lending");
  const content = project.listedModules[0]!.content;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const capability = newId();
  content.writeItems([{ type: "add", id: capability, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const feature = newId();
  content.writeItems([
    { type: "add", id: feature, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [capability] }, references: [], dependencies: [] },
  ]);
  signAll(content, "features-and-target-users");
  return { state: project.state, capability, feature };
}

function itemIn(state: ReturnType<typeof signedProject>["state"], register: string, id: string): StoredItem {
  const item = state.modules[0]!.content.registers[register]!.items.find((candidate) => candidate.id === id);
  assert.ok(item != null);
  return item;
}

describe("shared versions", () => {
  it("hold each version once, named by address in the items and stages that hold it", () => {
    const { state, capability, feature } = signedProject();
    assert.ok(itemIn(state, "features-and-target-users", feature).signature != null);
    const pieces = new PieceStore();
    const root = pieces.addressOf(state);
    const held = [...pieces.reachable([root])].map((address) => [address, pieces.get(address)!] as const);
    const versions = held.filter(([, piece]) => piece.level === "version");
    assert.ok(versions.length > 0);
    for (const [, piece] of held.filter(([, entry]) => entry.level === "item")) {
      const item = JSON.parse(piece.bytes) as Record<string, unknown>;
      const signature = item.signature as { version: unknown; basis: Record<string, unknown> } | null;
      if (signature != null) assert.match(String(signature.version), /^[0-9a-f]{64}$/);
      for (const entry of Object.values({ ...(item.basis as object), ...signature?.basis })) assert.match(String(entry), /^[0-9a-f]{64}$/);
    }
    // The capability's signed version is held once, though the feature's basis holds it too.
    const signed = itemIn(state, "capabilities", capability).signature!.version;
    const matching = versions.filter(([, piece]) => revisionOf(JSON.parse(piece.bytes)) === revisionOf(signed));
    assert.equal(matching.length, 1);

    // Read back from storage, the state is the one held, each version one object wherever it is held.
    const stored = new Map<Address, string>(held.map(([address, piece]) => [address, piece.bytes]));
    const reader = new PieceStore((address) => stored.get(address) ?? null);
    reader.adoptStored(root);
    const read = reader.stateAt(root);
    assert.equal(serializeProject(read), serializeProject(state));
    const readCapability = itemIn(read, "capabilities", capability);
    const readFeature = itemIn(read, "features-and-target-users", feature);
    assert.equal(readFeature.basis[capability], readCapability.signature!.version);
    assert.equal(readFeature.signature!.basis[capability], readCapability.signature!.version);
  });

  it("still read an item piece that holds its versions whole", () => {
    const { state, capability } = signedProject();
    const item = itemIn(state, "capabilities", capability);
    const bytes = JSON.stringify(item);
    const pieces = new PieceStore();
    assert.ok(pieces.adopt(addressOfBytes(bytes), bytes, "item"));
    assert.deepEqual(pieces.childrenAt(addressOfBytes(bytes)), []);
    assert.deepEqual(pieces.itemAt(addressOfBytes(bytes)), item);
  });
});

describe("stored cascades", () => {
  const version = (text: string) => ({ scope: "m", content: { text }, references: [], dependencies: [], removed: false });
  const first = version("one");
  const second = version("two");
  const write = (before: typeof first | null, after: typeof first) => ({ by: { kind: "spec owner" as const }, at: "2026-12-01T00:00:00.000Z", messageId: null, changes: [{ itemId: "i", kind: "purpose", before, after }] });
  const record = { "m/t": { writes: [write(null, first), write(first, second)], notes: [], reviewAnswers: [], parkRequests: [] } };

  it("keep each write and each version of a cascade on its own, each version once, by revision, and read back the same record", () => {
    const stored = storedCascadesRecord(record);
    const key = (kind: string, id: string | number) => JSON.stringify(["m/t", kind, id]);
    assert.deepEqual(Object.keys(stored).sort(), [key("write", 0), key("write", 1), key("version", revisionOf(first)), key("version", revisionOf(second))].sort());
    assert.equal((stored[key("write", 1)] as { changes: { before: unknown }[] }).changes[0]!.before, revisionOf(first));
    assert.equal(stored[key("version", revisionOf(first))], first);
    const read = parseStoredCascades(stored);
    assert.deepEqual(read, record);
    assert.equal(read["m/t"]!.writes[0]!.changes[0]!.after, read["m/t"]!.writes[1]!.changes[0]!.before);
    // An export holds versions whole, and reads the same.
    assert.deepEqual(parseCascadesRecord(JSON.parse(JSON.stringify(record))), record);
  });

  it("store a cascade read back from storage as the very values it was read from", () => {
    const stored = JSON.parse(JSON.stringify(storedCascadesRecord(record))) as Record<string, unknown>;
    const again = storedCascadesRecord(parseStoredCascades(stored));
    for (const [key, value] of Object.entries(stored)) assert.equal(again[key], value, key);
  });

  it("give an unchanged cascade the same stored value, so storage leaves it as it is", () => {
    const cascade = record["m/t"];
    const alone = storedCascadesRecord({ "m/t": cascade });
    const withOther = storedCascadesRecord({ "m/t": cascade, other: cascade });
    for (const [key, value] of Object.entries(alone)) assert.equal(withOther[key], value, key);
  });
});
