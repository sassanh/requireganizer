import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { FrontState, type MadeChange, parseThreadKey, storedCascadesRecord, type ThreadPlace, withImportedCascades } from "../modules/cascades";
import { CascadesHost } from "../modules/cascades/host";
import { parseCascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { coverageUnitId } from "../modules/workflow";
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

/** A module signed up to Requirements: user stories S and T, requirements R1 and R2 on S, and R3 on T; and two open threads on Requirements whose cascades start empty. */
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
  const scopeId = project.idOf(store);
  const writer = { kind: "agent" as const, agentId: "writer" };
  const first: ThreadPlace = { scopeId, threadId: store.openRegisterThread("requirements", "First.") };
  const second: ThreadPlace = { scopeId, threadId: store.openRegisterThread("requirements", "Second.") };
  /** An agent makes changes for a thread, joining its cascade. */
  const write = (place: ThreadPlace, ...changes: Change[]) => {
    const ids = changes.map((change) => (change.type === "add" ? change.id : change.item));
    const before = new Map(ids.map((id) => [id, store.versionOf(id)]));
    store.writeItems(changes, null, place.threadId);
    host.desk.noteWork(place, writer, null, ids.map((itemId): MadeChange => ({ itemId, kind: store.storedIndex.get(itemId)!.item.kind, before: before.get(itemId) ?? null, after: store.versionOf(itemId)! })));
  };
  const says = (itemId: string, obligation: string): Change => ({ type: "change", item: itemId, content: { ...store.storedIndex.get(itemId)!.item.content, obligation } });
  /** An agent replies in a thread, marking registers done; the reply's id. */
  const done = (place: ThreadPlace, ...registers: string[]): string => {
    store.answerThreads([{ threadId: place.threadId, text: "Done." }], writer);
    const messageId = store.threads.find(({ id }) => id === place.threadId)!.messages.at(-1)!.id;
    host.desk.noteWork(place, writer, messageId, [], { notes: [], withdrawn: [], reviewAnswer: null, done: registers.map((register) => ({ scopeId, register })) });
    return messageId;
  };
  /** Whose turn it is in each register at the front of a thread's cascade. */
  const front = (place: ThreadPlace) => Object.fromEntries(host.desk.work(place).front.map(({ register, state }) => [register, state]));
  return { host, store, sign, s, t, r1, r2, r3, feature, targetUser, first, second, write, says, done, front };
}

describe("the done mark of a cascade's work in a register", () => {
  it("moves a register from needing an update, to ready for review, to ready to sign, and to needing addressing on a finding", () => {
    const { host, store, s, r1, first, write, says, done, front } = spec();
    write(first, says(r1, "sign a stage once."));
    assert.deepEqual(front(first), { requirements: FrontState.NeedsUpdate });
    done(first, "requirements");
    assert.deepEqual(front(first), { requirements: FrontState.ReadyForReview });
    // The line shows R1, the unit there on signed ground; a Review answer that checked only R1 leaves the coverage of its story, which rests on R1, unchecked.
    assert.deepEqual(host.desk.front(first)[0]!.units, [r1]);
    const agentId = "agent-a";
    const answer = (checked: string[]) => {
      store.answerThreads([{ threadId: first.threadId, text: "Reviewed." }], { kind: "agent", agentId });
      const messageId = store.threads.find(({ id }) => id === first.threadId)!.messages.at(-1)!.id;
      host.desk.noteWork(first, { kind: "agent", agentId }, messageId, [], { notes: [], withdrawn: [], reviewAnswer: { checked: checked.map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! })) } });
    };
    answer([r1]);
    assert.deepEqual(front(first), { requirements: FrontState.ReadyForReview });
    answer([r1, coverageUnitId("requirements", s)]);
    assert.deepEqual(front(first), { requirements: FrontState.ReadyToSign });
    // A finding on R1 after the mark sends the register back to the agent.
    store.answerThreads([{ threadId: first.threadId, text: "One thing." }], { kind: "agent", agentId });
    const found = store.threads.find(({ id }) => id === first.threadId)!.messages.at(-1)!.id;
    host.desk.noteWork(first, { kind: "agent", agentId }, found, [], { notes: [{ kind: "finding", itemId: r1, revision: "r", rule: "rule", how: "how" }], withdrawn: [], reviewAnswer: null });
    assert.deepEqual(front(first), { requirements: FrontState.NeedsAddressing });
    host.desk.dismiss(first, host.desk.openNotes(first)[0]!.id);
    assert.deepEqual(front(first), { requirements: FrontState.ReadyToSign });
  });

  it("judges each unit by the latest Review answer that checked it, not only the thread's latest", () => {
    const { host, store, s, r1, r2, first, write, says, done, front } = spec();
    write(first, says(r1, "sign a stage once."), says(r2, "refuse a stage that is closed."));
    done(first, "requirements");
    const answer = (checked: string[]) => {
      store.answerThreads([{ threadId: first.threadId, text: "Reviewed." }], { kind: "agent", agentId: "a" });
      const messageId = store.threads.find(({ id }) => id === first.threadId)!.messages.at(-1)!.id;
      host.desk.noteWork(first, { kind: "agent", agentId: "a" }, messageId, [], { notes: [], withdrawn: [], reviewAnswer: { checked: checked.map((unitId) => ({ unitId, covers: store.signingCovers(unitId)! })) } });
    };
    answer([r1]);
    assert.equal(front(first).requirements, FrontState.ReadyForReview);
    answer([r2, coverageUnitId("requirements", s)]);
    assert.equal(front(first).requirements, FrontState.ReadyToSign);
  });

  it("stops counting when an agent changes a unit there or adds one, or when what one rests on changes", () => {
    const { host, store, sign, s, r1, first, write, says, done, front, feature } = spec();
    write(first, says(r1, "sign a stage once."));
    done(first, "requirements");
    write(first, says(r1, "sign a stage just once."));
    assert.deepEqual(front(first), { requirements: FrontState.NeedsUpdate });

    done(first, "requirements");
    write(first, requirement(newId(), "list the stages.", [s]));
    assert.deepEqual(front(first), { requirements: FrontState.NeedsUpdate });

    done(first, "requirements");
    assert.equal(front(first).requirements, FrontState.ReadyForReview);
    // Changing the story R1 and R2 rest on moves the front to Needs; once it is signed, the mark no longer counts.
    write(first, { type: "change", item: s, content: { ...store.storedIndex.get(s)!.item.content, outcome: "to sign every stage in order" } });
    assert.deepEqual(Object.keys(front(first)), ["needs"]);
    sign(s, coverageUnitId("needs", feature));
    assert.deepEqual(front(first).requirements, FrontState.NeedsUpdate);
  });

  it("keeps counting when the spec owner signs a unit there", () => {
    const { host, sign, r1, r2, first, write, says, done, front } = spec();
    write(first, says(r1, "sign a stage once."), says(r2, "refuse a stage that is closed."));
    done(first, "requirements");
    sign(r1);
    assert.deepEqual(front(first), { requirements: FrontState.ReadyForReview });
  });

  it("belongs to one cascade: another cascade in the same register keeps its own", () => {
    const { host, r1, r3, first, second, write, says, done, front } = spec();
    write(first, says(r1, "sign a stage once."));
    write(second, says(r3, "show what waits for whom."));
    done(first, "requirements");
    assert.deepEqual(front(first), { requirements: FrontState.ReadyForReview });
    assert.deepEqual(front(second), { requirements: FrontState.NeedsUpdate });
    done(second, "requirements");
    assert.equal(front(second).requirements, FrontState.ReadyForReview);
  });

  it("leaves the front with its register once everything there is signed", () => {
    const { host, sign, s, r1, first, write, says, done, front } = spec();
    write(first, says(r1, "sign a stage once."));
    done(first, "requirements");
    sign(r1, coverageUnitId("requirements", s));
    // The front moves on to the coverage of R1 in Acceptance Criteria, with no mark of its own.
    assert.deepEqual(front(first), { "acceptance-criteria": FrontState.NeedsUpdate });
  });

  it("is kept and read back through storage and an export, and merged with every other mark", () => {
    const { host, r1, first, write, says, done } = spec();
    write(first, says(r1, "sign a stage once."));
    done(first, "requirements");
    const kept = host.desk.kept;
    const stored = storedCascadesRecord(kept);
    const [key] = Object.keys(kept);
    const mark = kept[key!]!.doneMarks[0]!;
    assert.deepEqual(withImportedCascades(stored, {})[key!]?.doneMarks, [mark]);
    assert.deepEqual(parseCascadesRecord(JSON.parse(JSON.stringify(kept)))[key!]?.doneMarks, [mark]);
    const later = { ...mark, messageId: "later", at: "9999-01-01T00:00:00.000Z", units: [] };
    const merged = withImportedCascades(stored, storedCascadesRecord({ [key!]: { ...kept[key!]!, doneMarks: [later] } }));
    assert.deepEqual(merged[key!]?.doneMarks, [mark, later]);
    assert.deepEqual(parseThreadKey(key!), first);
  });
});

/** A project whose agent, let in, opened a thread on the domain model and added an item there for it, with no reply yet, so the thread is still assigned to it. */
async function agentWork() {
  const session = new ProjectSession(new MemoryPersistenceAdapter());
  session.start();
  const host = new ProjectHost(session, noTemplates(), memorySessions());
  const page = new ProjectClient(() => linkInProcess(host));
  page.open();
  await settle();
  await page.selectProject((await page.createProject("P")).id, "P");
  const agent = new HostClient(() => linkInProcess(host, { store: false }));
  agent.open();
  agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
  await settle();
  const named = await agent.agents.callAgentTool("name_yourself", { name: "Bob" });
  const agentId = /id is (\w+)/.exec(named)?.[1] ?? assert.fail(named);
  await page.agents.answerLetIn(agentId, true);
  await settle();
  const { scopes } = JSON.parse(await agent.agents.callAgentTool("get_workflow_state", { agentId })) as { scopes: { id: string }[] };
  const scopeId = scopes[0]!.id;
  const opened = await agent.agents.callAgentTool("open_thread", { agentId, scope: scopeId, register: "domain-model", text: "Write the domain." });
  const threadId = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
  await agent.agents.callAgentTool("write_items", { agentId, scope: scopeId, thread: threadId, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] });
  await settle();
  page.delegation.setConfirmer(async (request) => [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)]);
  const front = () => page.cascades.getView().cascades.find((each) => each.threadId === threadId)?.front.map(({ register, state }) => ({ register, state })) ?? [];
  const call = (name: string, args: Record<string, unknown>) => agent.agents.callAgentTool(name, { agentId, ...args });
  const thread = async () => JSON.parse(await call("get_thread", { threadId })) as Record<string, unknown> & { cascade?: { front?: unknown } };
  return { page, agentId, scopeId, threadId, front, call, thread };
}

describe("an agent's done mark", () => {
  it("is given with its reply for a register at the front, refused for any other, and taken back with the reply by an undo", async () => {
    const { page, scopeId, threadId, front, call, thread } = await agentWork();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.NeedsUpdate }]);
    assert.deepEqual((await thread()).cascade?.front, [{ scope: scopeId, register: "domain-model", state: FrontState.NeedsUpdate }]);
    // The register panel's dot follows the front, the domain model, which is no stage, included.
    const { openFront } = await import("../modules/cascades/ui/front");
    const cascades = { view: page.cascades.getView(), scopes: [{ id: scopeId, name: null }], scopeStore: page.moduleStore } as unknown as Parameters<typeof openFront>[0];
    assert.deepEqual([...openFront(cascades)], [`${scopeId}/domain-model`]);
    await assert.rejects(call("reply_to_thread", { threadId, text: "Done.", done: [{ register: "needs" }] }), /not at the front/);
    await call("reply_to_thread", { threadId, text: "The domain is written.", done: [{ register: "domain-model" }] });
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.ReadyForReview }]);
    assert.deepEqual((await thread()).cascade?.front, [{ scope: scopeId, register: "domain-model", state: FrontState.ReadyForReview }]);
    // Once a reply is taken back, so is the mark it gave; a redo brings both back.
    await page.undo();
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.NeedsUpdate }]);
    await page.redo();
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.ReadyForReview }]);
    // An agent the thread is not assigned to marks nothing.
    await assert.rejects(call("reply_to_thread", { threadId, text: "Done.", done: [{ register: "domain-model" }] }), /not assigned to you now/);
  });

  it("is given with a write's reply for a register the write changes, and stops counting when an undo takes the write's change back", async () => {
    const { page, scopeId, threadId, front, call } = await agentWork();
    await call("write_items", { scope: scopeId, thread: threadId, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Fee", lowercaseName: "fee", plural: "Fees", lowercasePlural: "fees", description: "A fee." } }], reply: { text: "Added the fee.", done: [{ register: "domain-model" }] } });
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.ReadyForReview }]);
    await page.undo();
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.NeedsUpdate }]);
  });

  it("is refused in a thread asking for a review", async () => {
    const { page, agentId, scopeId, threadId, front, call } = await agentWork();
    await page.delegation.requestReview({ scopeId, register: "domain-model", threadId, of: "everything", covers: { scopeId, registers: ["domain-model"] }, text: "" }, { agent: agentId });
    await settle();
    await assert.rejects(call("reply_to_thread", { threadId, text: "Nothing breaks a rule.", answer: "review", done: [{ register: "domain-model" }] }), /asks for a review, so the reply marks no register done/);
    await call("reply_to_thread", { threadId, text: "Nothing breaks a rule.", answer: "review" });
    await settle();
    assert.deepEqual(front(), [{ register: "domain-model", state: FrontState.NeedsUpdate }]);
  });
});
