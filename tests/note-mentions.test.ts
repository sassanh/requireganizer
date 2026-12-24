import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import type { ConfirmationRequest } from "../modules/delegation";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import type { NamedUnit } from "../shared/lib/errors";
import { UserFacingError } from "../shared/lib/errors";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The units a refusal names, apart from its words. */
function unitsOf(error: unknown): NamedUnit[] {
  assert.ok(error instanceof UserFacingError, String(error));
  assert.ok(error.text != null, `${error.message} names no unit.`);
  return error.text.parts.filter((part): part is NamedUnit => typeof part !== "string");
}

describe("a finding's and a choice's text", () => {
  it("marks the items it names as a reply does, which agents read by fingerprint and the spec owner sees as chips", async () => {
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
    const asked: ConfirmationRequest[] = [];
    page.delegation.setConfirmer(async (request) => {
      asked.push(request);
      return [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)];
    });
    const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text) as { scopes: { id: string }[] };
    const scope = scopes[0]!.id;
    const shown = () => page.getSnapshot().store.openableScope(scope)!;
    const opened = (await agent.agents.callAgentTool("open_thread", { agentId: bob, scope, register: "domain-model", text: "Write the domain." })).text;
    const work = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
    await agent.agents.callAgentTool("write_items", { agentId: bob, scope, thread: work, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] });
    await settle();
    const loan = shown().registerUnits("domain-model")[0]!.itemId;

    // A thread opens on no unit the cascade holds; the refusal names the cascade's thread with the unit it is on, here the register.
    await assert.rejects(Promise.resolve(shown().messageUnit(loan, "Why a loan?")), (error) => {
      assert.match(String(error), /No thread opens on what a cascade holds/);
      return true;
    });

    await page.delegation.requestReview({ scopeId: scope, register: "domain-model", threadId: work, of: "everything", covers: { scopeId: scope, registers: ["domain-model"] }, text: "" }, { agent: cat });
    await settle();
    const read = JSON.parse((await agent.agents.callAgentTool("get_items", { agentId: cat, scope, register: "domain-model" })).text) as { items: { fingerprint: string }[] };
    const fingerprint = read.items[0]!.fingerprint;
    const rules = (await agent.agents.callAgentTool("get_register_rules", { agentId: cat, scope, register: "domain-model" })).text;
    const rule = (/"rules":\s*\[\s*"((?:[^"\\]|\\.)*)"/.exec(rules)?.[1] ?? assert.fail(rules)).replace(/\\(.)/g, "$1");
    const finding = (how: string) => ({ agentId: cat, threadId: work, text: "One finding.", answer: "review", findings: [{ units: [{ item: fingerprint }], rule, how }] });

    // A mark naming no item refuses the reply, as it refuses a reply's text.
    assert.match(await agent.agents.callAgentTool("reply_to_thread", finding("[XX-99](item:nothing) is missing.")).then(({ text }) => text).catch(String), /nothing/);

    await agent.agents.callAgentTool("reply_to_thread", finding(`[Loan](item:${fingerprint}#capitalized-singular) says too little.`));
    await settle();
    const note = page.cascades.getView().cascades.flatMap(({ notes }) => notes).find(({ body }) => body.kind === "finding") ?? assert.fail("No finding was kept.");
    assert.equal(note.body.kind === "finding" ? note.body.how : null, `[](item:${loan}#capitalized-singular) says too little.`);
    const thread = JSON.parse((await agent.agents.callAgentTool("get_thread", { agentId: bob, threadId: work })).text) as { cascade: { findings: { how: string }[] } };
    // Agents read it back as they read a reply's text: each item by its code.
    assert.match(thread.cascade.findings[0]!.how, new RegExp(`^\\[[A-Z]+-\\d+\\]\\(item:${fingerprint}#capitalized-singular\\) says too little\\.$`));

    // Resolving the thread asks to confirm closing the finding, naming the unit it is on and the item its text names, each as a chip.
    asked.length = 0;
    await Promise.resolve(shown().sign(loan, shown().signingCovers(loan)!));
    await settle();
    await Promise.resolve(shown().resolveThread(work));
    await settle();
    const closing = asked.flatMap(({ notes }) => notes).find(({ parts }) => parts != null) ?? assert.fail("No note named units.");
    const units = closing.parts!.filter((part): part is NamedUnit => typeof part !== "string");
    assert.deepEqual(units.map(({ unitId, scopeId }) => [unitId, scopeId]), [[loan, scope], [loan, scope]]);
    assert.equal(closing.text, closing.parts!.map((part) => (typeof part === "string" ? part : part.label)).join(""));
  });
});

describe("a write's refusal", () => {
  it("names each item it is about as a unit", async () => {
    const { createProjectStore, blankProjectState } = await import("../modules/modules");
    const { newId } = await import("../shared/utilities");
    const project = createProjectStore(blankProjectState(), []);
    project.enableModules("Lending");
    const content = project.listedModules[0]!.content;
    const loan = newId();
    content.writeItems([{ type: "add", id: loan, register: "domain-model", kind: "thing", content: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." }, references: [], dependencies: [] }]);
    let refusal: unknown = null;
    try {
      content.writeItems([{ type: "change", item: loan, dependencies: [loan] }]);
    } catch (error) {
      refusal = error;
    }
    const units = unitsOf(refusal);
    assert.ok(units.some(({ unitId, label, scopeId }) => unitId === loan && label === content.codeOf(loan) && scopeId === project.idOf(content)), String(refusal));
    // Agents read it as before: each item by its code.
    assert.match(String((refusal as Error).message), new RegExp(`^${content.codeOf(loan)}`));
    // A text's marked mentions read as plain words, and as units on the page.
    const text = content.namedText(`See [](item:${loan}) and [](item:gone).`);
    assert.equal(String(text), content.readableText(`See [](item:${loan}) and [](item:gone).`));
    assert.deepEqual(text.parts.filter((part) => typeof part !== "string").map((part) => (typeof part === "string" ? part : part.unitId)), [loan, "gone"]);
  });
});
