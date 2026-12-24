import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exportedCascades, importedCascades, storedCascadesRecord, threadKey, withImportedCascades } from "../modules/cascades";
import type { CascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { buildExport, DEFAULT_EXPORT_OPTIONS, NOTHING_EXPORTED_BESIDE, readExport, serializeProject, threadsOf } from "../modules/storage";

/** A cascade that keeps one write of the spec owner's, with no item changes, made at `at`. */
const cascadeAt = (at: string) => ({ writes: [{ by: { kind: "spec owner" }, at, messageId: null, changes: [] }], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] });

const EMPTY = { writes: [], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };

/** A project with modules and two threads on Lending's Module Overview, the second resolved, and the record keeping a cascade for each, one for a thread it no longer holds, and an empty one. */
function projectWithThreads() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const lending = project.listedModules[0]!;
  const open = lending.content.openRegisterThread("module-overview", "Write the purpose.");
  const resolved = lending.content.openRegisterThread("module-overview", "Check the purpose.");
  lending.content.resolveThread(resolved);
  const openKey = threadKey({ scopeId: lending.id, threadId: open });
  const resolvedKey = threadKey({ scopeId: lending.id, threadId: resolved });
  const goneKey = threadKey({ scopeId: lending.id, threadId: "gone" });
  const emptyKey = threadKey({ scopeId: lending.id, threadId: open.replace(/.$/, (last) => (last === "0" ? "1" : "0")) });
  const record = { [openKey]: cascadeAt("2026-12-01T00:00:00.000Z"), [resolvedKey]: cascadeAt("2026-12-02T00:00:00.000Z"), [goneKey]: cascadeAt("2026-12-03T00:00:00.000Z"), [emptyKey]: EMPTY } as CascadesRecord;
  // The record as storage keeps it, which an export reads.
  return { state: project.state, record, stored: storedCascadesRecord(record), openKey, resolvedKey, goneKey };
}

describe("exports carry cascades", () => {
  it("hold the cascade of each thread they hold, and an import reads them back with the project", () => {
    const { state, record, stored, openKey, resolvedKey } = projectWithThreads();
    const text = buildExport(state, DEFAULT_EXPORT_OPTIONS, (exported) => ({ ...NOTHING_EXPORTED_BESIDE, cascades: exportedCascades(stored, threadsOf(exported)) }));
    const read = readExport(JSON.parse(text));
    assert.equal(serializeProject(read.state), serializeProject(state));
    assert.deepEqual(Object.keys(read.beside.cascades ?? {}).sort(), [openKey, resolvedKey].sort());
    assert.deepEqual(read.beside.cascades?.[openKey], record[openKey]);
  });

  it("leave out the cascades of the threads an export leaves out", () => {
    const { state, stored, openKey } = projectWithThreads();
    const openOnly = buildExport(state, { ...DEFAULT_EXPORT_OPTIONS, threads: { which: "open", withTimes: true } }, (exported) => ({ ...NOTHING_EXPORTED_BESIDE, cascades: exportedCascades(stored, threadsOf(exported)) }));
    assert.deepEqual(Object.keys(readExport(JSON.parse(openOnly)).beside.cascades ?? {}), [openKey]);
    const none = buildExport(state, { ...DEFAULT_EXPORT_OPTIONS, threads: "none" }, (exported) => ({ ...NOTHING_EXPORTED_BESIDE, cascades: exportedCascades(stored, threadsOf(exported)) }));
    assert.equal(none, buildExport(state, { ...DEFAULT_EXPORT_OPTIONS, threads: "none" }));
    assert.equal(readExport(JSON.parse(none)).beside.cascades, null);
  });

  it("read an export with no cascades as before, and refuse cascades that are not an object", () => {
    const { state } = projectWithThreads();
    const plain = buildExport(state, DEFAULT_EXPORT_OPTIONS);
    assert.equal(plain, serializeProject(state));
    assert.equal(readExport(JSON.parse(plain)).beside.cascades, null);
    assert.throws(() => readExport({ ...JSON.parse(plain), cascades: [] }), /cascades must be an object/);
  });

  it("hold no cascades without thread times or without signatures", () => {
    const { state, stored } = projectWithThreads();
    const besideOf = (exported: Parameters<typeof threadsOf>[0]) => ({ ...NOTHING_EXPORTED_BESIDE, cascades: exportedCascades(stored, threadsOf(exported)) });
    for (const options of [
      { ...DEFAULT_EXPORT_OPTIONS, threads: { which: "all", withTimes: false } } as const,
      { ...DEFAULT_EXPORT_OPTIONS, signatures: "none" } as const,
    ]) {
      assert.equal(readExport(JSON.parse(buildExport(state, options, besideOf))).beside.cascades, null);
    }
  });

  it("take from a file only the cascades of the threads it holds", () => {
    const { state, record, openKey, resolvedKey } = projectWithThreads();
    const file = JSON.parse(buildExport(state, DEFAULT_EXPORT_OPTIONS, () => ({ ...NOTHING_EXPORTED_BESIDE, cascades: record })));
    const read = readExport(file);
    assert.deepEqual(Object.keys(importedCascades(read.beside.cascades, threadsOf(read.state))).sort(), [openKey, resolvedKey].sort());
  });

  it("merge an imported cascade with the same thread's, losing nothing kept since the export, and keep every other", () => {
    const { record, openKey, resolvedKey, goneKey } = projectWithThreads();
    const exported = record[openKey]!;
    const note = { id: "n1", agentId: "a1", at: "2026-12-01T00:00:01.000Z", messageId: null, body: { kind: "choice", itemId: "i1", revision: "r1", choice: "Which?" }, closed: null };
    const imported = { [openKey]: { ...exported, notes: [note] } };
    const later = { by: { kind: "spec owner" }, at: "2026-12-05T00:00:00.000Z", messageId: null, changes: [] };
    const closed = { ...note, closed: { how: "dismissed", at: "2026-12-05T00:00:00.000Z" } };
    const kept = { [openKey]: { ...exported, writes: [...exported.writes, later], notes: [closed] }, [goneKey]: record[goneKey] };
    const merged = withImportedCascades(storedCascadesRecord(kept as CascadesRecord), storedCascadesRecord(imported as CascadesRecord));
    assert.deepEqual(merged[openKey]?.writes, [...exported.writes, later]);
    assert.deepEqual(merged[openKey]?.notes, [closed]);
    assert.deepEqual(merged[goneKey], record[goneKey]);
    assert.equal(merged[resolvedKey], undefined);
    const fresh = withImportedCascades({}, storedCascadesRecord(imported as CascadesRecord));
    assert.deepEqual(fresh[openKey]?.notes, [note]);
  });
});
