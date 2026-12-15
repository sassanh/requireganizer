import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exportedAgents } from "../modules/agents";
import { threadKey } from "../modules/cascades";
import { exportedDelegation } from "../modules/delegation";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID } from "../modules/modules";
import { buildExport, DEFAULT_EXPORT_OPTIONS, NOTHING_EXPORTED_BESIDE, readExport, serializeProject, threadsOf } from "../modules/storage";

const AT = "2026-12-01T00:00:00.000Z";

/** A project with modules and two threads on Lending's Module Overview, the second resolved, with agents and Delegation's record of both threads and of one gone. */
function projectWithAgents() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules(LEGACY_MODULE_ID, "Lending");
  const lending = project.listedModules[0]!;
  const open = lending.content.openRegisterThread("module-overview", "Write the purpose.");
  const resolved = lending.content.openRegisterThread("module-overview", "Check the purpose.");
  lending.content.resolveThread(resolved);
  const place = (threadId: string) => ({ scopeId: lending.id, threadId });
  const agents = {
    agents: [
      { id: "writer", kind: "coding", name: "Claude-SpecWriter", session: null, namedAt: AT, timeline: [], details: null },
      { id: "helper", kind: "internal", name: null, templateId: "t", templateName: "Helper", startedAt: AT, timeline: [{ kind: "archived", at: AT }], context: [] },
    ],
    letIn: ["writer"],
  };
  const assignment = (id: string, threadId: string) => ({ id, ...place(threadId), agentId: "writer", since: AT, until: null, end: null });
  const delegation = {
    waits: [{ id: "w1", ...place(open), messageId: "m1", since: AT, ended: null }],
    assignments: [assignment("a1", open), assignment("a2", resolved), assignment("a3", "gone")],
    failures: { [threadKey(place("gone"))]: { agentId: "writer", why: "No answer.", at: AT } },
    scopeAgents: { [lending.id]: "writer" },
    writers: [{ itemId: "item", revision: "r", agentId: "writer" }],
    startedIn: { helper: place(resolved) },
  };
  return { state: project.state, agents, delegation, open, resolved };
}

const besideOf = (agents: unknown, delegation: unknown) => (exported: Parameters<typeof threadsOf>[0]) => ({
  ...NOTHING_EXPORTED_BESIDE,
  agents: exportedAgents(agents),
  delegation: exportedDelegation(delegation, threadsOf(exported)),
});

describe("exports carry agents", () => {
  it("hold the agents and what Delegation keeps of the threads they hold, and an import reads them back", () => {
    const { state, agents, delegation } = projectWithAgents();
    const read = readExport(JSON.parse(buildExport(state, DEFAULT_EXPORT_OPTIONS, besideOf(agents, delegation))));
    assert.equal(serializeProject(read.state), serializeProject(state));
    assert.deepEqual(exportedAgents(read.beside.agents), agents);
    const kept = exportedDelegation(read.beside.delegation, threadsOf(read.state))!;
    assert.deepEqual(kept.assignments.map(({ id }) => id), ["a1", "a2"]);
    assert.deepEqual(kept.waits.map(({ id }) => id), ["w1"]);
    assert.deepEqual(kept.failures, {});
    assert.deepEqual(kept.scopeAgents, delegation.scopeAgents);
    assert.deepEqual(kept.writers, delegation.writers);
    assert.deepEqual(kept.startedIn, delegation.startedIn);
  });

  it("leave out what goes with the threads an export leaves out", () => {
    const { state, agents, delegation } = projectWithAgents();
    const openOnly = readExport(JSON.parse(buildExport(state, { ...DEFAULT_EXPORT_OPTIONS, threads: { which: "open", withTimes: true } }, besideOf(agents, delegation))));
    const kept = exportedDelegation(openOnly.beside.delegation, threadsOf(openOnly.state))!;
    assert.deepEqual(kept.assignments.map(({ id }) => id), ["a1"]);
    assert.deepEqual(kept.startedIn, {});
    assert.deepEqual(exportedAgents(openOnly.beside.agents), agents);
  });

  it("hold neither when asked not to, nor when there are none", () => {
    const { state, agents, delegation } = projectWithAgents();
    const without = buildExport(state, { ...DEFAULT_EXPORT_OPTIONS, agents: false }, besideOf(agents, delegation));
    assert.equal(without, serializeProject(state));
    assert.equal(buildExport(state, DEFAULT_EXPORT_OPTIONS, besideOf(null, null)), serializeProject(state));
    const read = readExport(JSON.parse(without));
    assert.equal(read.beside.agents, null);
    assert.equal(read.beside.delegation, null);
    assert.throws(() => readExport({ ...JSON.parse(without), agents: [] }), /agents must be an object/);
    assert.throws(() => readExport({ ...JSON.parse(without), delegation: "x" }), /delegation must be an object/);
  });
});
