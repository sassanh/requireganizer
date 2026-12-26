import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { observable, runInAction } from "mobx";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { type MadeChange, threadKey } from "../modules/cascades";
import { ProjectCascades } from "../modules/cascades/holds";
import type { CascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { NotApprovedReason } from "../modules/workflow";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";
import { newId } from "../shared/utilities";

type Content = ReturnType<typeof createProjectStore>["listedModules"][number]["content"];

const AT = "2026-12-16T00:00:00.000Z";
const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function signAll(content: Content, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/**
 * A project whose Lending module has a signed capability A and feature B
 * under A, a thread on the features register, and a thread on B itself, the
 * project's thread rules being its cascades, whose record starts empty.
 */
function heldFeature() {
  const record = observable.box<CascadesRecord>({}, { deep: false });
  const project = createProjectStore(blankProjectState(), [], { threadRules: (store) => new ProjectCascades(store, () => record.get()) });
  project.enableModules("Lending");
  const content = project.listedModules[0]!.content;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const b = newId();
  content.writeItems([{ type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] }]);
  signAll(content, "features-and-target-users");
  // Opened first: a thread on Capabilities closes the stage B is in to new threads.
  const onB = content.messageUnit(b, "Is the order right?");
  const cascade = content.openRegisterThread("capabilities", "Rename the capability.");
  const scopeId = project.idOf(content);
  const cascades = new ProjectCascades(project, () => record.get());
  const changeA = () => {
    const before = content.versionOf(a)!;
    content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]);
    const made: MadeChange = { itemId: a, kind: "capability", before, after: content.versionOf(a)! };
    runInAction(() => record.set({ [threadKey({ scopeId, threadId: cascade })]: { writes: [{ by: { kind: "spec owner" }, at: AT, messageId: null, changes: [made] }], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] } }));
  };
  return { content, a, b, cascade, onB, cascades, changeA };
}

describe("a thread with no change of its own on what another cascade holds", () => {
  it("is frozen, and keeps its unit from being approved only while it is not", () => {
    const { content, b, cascade, onB, cascades, changeA } = heldFeature();
    const openThreadOnB = () => content.itemState(b)!.reasons.includes(NotApprovedReason.OpenThread);
    assert.equal(cascades.frozenBy(onB), null);
    assert.equal(openThreadOnB(), true);
    changeA();
    // A's change holds B, which rests on it: the thread on B is frozen and keeps nothing from being approved.
    assert.equal(cascades.frozenBy(onB)?.thread.id, cascade);
    assert.equal(cascades.blocksWhatItIsOn(onB), false);
    assert.equal(openThreadOnB(), false);
    // A signed, B is out of date through A's change and still held.
    signAll(content, "capabilities");
    assert.equal(cascades.frozenBy(onB)?.thread.id, cascade);
    assert.equal(openThreadOnB(), false);
    // B signed again, nothing is held, and the thread on B is open as any thread is.
    signAll(content, "features-and-target-users");
    assert.equal(cascades.frozenBy(onB), null);
    assert.equal(openThreadOnB(), true);
  });
});

describe("the spec owner and agents, on what a cascade holds", () => {
  it("open no thread on a held unit, write nothing in a frozen thread, and see a resolved thread with the items it changed", async () => {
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
    const named = async (name: string) => /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name })).text)?.[1] ?? assert.fail(`${name} got no id.`);
    const bob = await named("Bob");
    const cat = await named("Cat");
    await page.agents.answerLetIn(bob, true);
    await page.agents.answerLetIn(cat, true);
    await settle();
    page.delegation.setConfirmer(async (request) => [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)]);
    const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text) as { scopes: { id: string }[] };
    const scope = scopes[0]!.id;
    const shown = () => page.getSnapshot().store.openableScope(scope)!;
    const opened = (await agent.agents.callAgentTool("open_thread", { agentId: bob, scope, register: "domain-model", text: "Write the domain." })).text;
    const work = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
    const added = (await agent.agents.callAgentTool("write_items", { agentId: bob, scope, thread: work, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] })).text;
    await settle();
    const loan = shown().registerUnits("domain-model")[0]!.unitId;

    // The cascade holds the loan it added: no thread opens on it.
    await assert.rejects(Promise.resolve(shown().messageUnit(loan, "Why a loan?")), /No thread opens on what a cascade holds/);

    // Signed, the loan is held no more, and a thread opens on it.
    await Promise.resolve(shown().sign(loan, shown().signingCovers(loan)!));
    await settle();
    const onLoan = (await Promise.resolve(shown().messageUnit(loan, "Why a loan?"))) as string;
    await settle();

    // The cascade changes the loan again: the thread on it, with no change of its own, is frozen.
    const fingerprint = /fingerprint (\w+)/.exec(added)?.[1] ?? assert.fail(added);
    const read = JSON.parse((await agent.agents.callAgentTool("get_items", { agentId: bob, scope, register: "domain-model" })).text) as { items: { fingerprint: string }[] };
    const now = read.items[0]?.fingerprint ?? fingerprint;
    await agent.agents.callAgentTool("write_items", { agentId: bob, scope, thread: work, changes: [{ action: "change", item: now, fields: { description: "A loan of a book." } }] });
    await settle();
    assert.equal(page.cascades.getView().frozen[onLoan]?.threadId, work);
    await assert.rejects(Promise.resolve(shown().replyAsSpecOwner(onLoan, "And now?")), /The thread is frozen while/);
    const waiting = page.delegation.getView().waiting.find(({ thread }) => thread.id === onLoan) ?? assert.fail("The thread on the loan does not wait.");
    await assert.rejects(page.delegation.assignThread(waiting.key, { agent: cat }), /The thread is frozen while/);

    // Signed again, the thread on the loan is open as any thread is; the cascade's thread, resolved, shows with the loan it changed.
    await Promise.resolve(shown().sign(loan, shown().signingCovers(loan)!));
    await settle();
    assert.equal(page.cascades.getView().frozen[onLoan], undefined);
    await Promise.resolve(shown().resolveThread(work));
    await settle();
    assert.deepEqual(page.cascades.getView().resolvedOn[loan], [{ scopeId: scope, threadId: work }]);
  });
});
