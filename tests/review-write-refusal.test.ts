import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("an agent that has a thread for a review", () => {
  it("is refused item writes for that thread only, and writes for another thread it has", async () => {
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
    const opened = async (agentId: string, text: string) =>
      /Opened thread (\S+)/.exec((await agent.agents.callAgentTool("open_thread", { agentId, scope, register: "domain-model", text })).text)?.[1] ?? assert.fail(`${text} was not opened.`);
    const add = (agentId: string, thread: string, name: string) =>
      agent.agents.callAgentTool("write_items", { agentId, scope, thread, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name, lowercaseName: name.toLowerCase(), plural: `${name}s`, lowercasePlural: `${name.toLowerCase()}s`, description: `A ${name}.` } }] }).then(({ text }) => text);
    // Bob has his own thread for work; Cat writes in hers, which then asks Bob for a review.
    const own = await opened(bob, "Own work.");
    const reviewed = await opened(cat, "Cat's work.");
    await add(cat, reviewed, "Car");
    await settle();
    await page.delegation.requestReview({ scopeId: scope, register: "domain-model", threadId: reviewed, of: "everything", covers: { scopeId: scope, registers: ["domain-model"] }, text: "" }, { agent: bob });
    await settle();
    const held = page.delegation.getView().waiting.filter(({ holder }) => holder?.agentId === bob).map(({ thread, ask }) => [thread.id, ask.kind]);
    assert.deepEqual(new Map(held as [string, string][]), new Map([[own, "message"], [reviewed, "review"]]));

    await assert.rejects(add(bob, reviewed, "Boat"), /assigned to you for a review, so your changes for it are refused/);
    assert.match(await add(bob, own, "Loan"), /Added: /);
  });
});
