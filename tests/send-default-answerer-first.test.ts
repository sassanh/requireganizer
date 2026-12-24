import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { threadKey } from "../modules/cascades";
import { firstAgent } from "../modules/delegation/ui/choices";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A project with two agents, Bob and Carol, each let in. */
async function twoAgents() {
  const session = new ProjectSession(new MemoryPersistenceAdapter());
  session.start();
  const host = new ProjectHost(session, noTemplates(), memorySessions());
  const page = new ProjectClient(() => linkInProcess(host));
  page.open();
  await settle();
  await page.selectProject((await page.createProject("P")).id, "P");
  page.delegation.setConfirmer(async (request) => [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)]);
  const letIn = async (name: string) => {
    const agent = new HostClient(() => linkInProcess(host, { store: false }));
    agent.open();
    agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
    await settle();
    const named = (await agent.agents.callAgentTool("name_yourself", { name })).text;
    const agentId = /id is (\w+)/.exec(named)?.[1] ?? assert.fail(named);
    await page.agents.answerLetIn(agentId, true);
    await settle();
    return { agent, agentId };
  };
  const bob = await letIn("Bob");
  const carol = await letIn("Carol");
  const { scopes } = JSON.parse((await bob.agent.agents.callAgentTool("get_workflow_state", { agentId: bob.agentId })).text) as { scopes: { id: string }[] };
  const scopeId = scopes[0]!.id;
  /** The agent opens a thread on the domain model and adds a thing there; the thread's id. */
  const openAndAdd = async ({ agent, agentId }: { agent: HostClient; agentId: string }, name: string) => {
    const opened = (await agent.agents.callAgentTool("open_thread", { agentId, scope: scopeId, register: "domain-model", text: `Add ${name}.` })).text;
    const threadId = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
    const lower = name.toLowerCase();
    const wrote = (await agent.agents.callAgentTool("write_items", { agentId, scope: scopeId, thread: threadId, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name, lowercaseName: lower, plural: `${name}s`, lowercasePlural: `${lower}s`, description: `A ${lower}.` } }] })).text;
    await settle();
    assert.doesNotMatch(wrote, /refused/i, wrote);
    return threadId;
  };
  const sendFirst = (threadId: string) => page.delegation.getView().defaults[threadKey({ scopeId, threadId })]?.send;
  return { page, bob, carol, scopeId, openAndAdd, sendFirst };
}

describe("the agent a thread's message goes to first", () => {
  it("is the agent that last answered in the thread, though another agent changed its register later", async () => {
    const { bob, carol, openAndAdd, sendFirst } = await twoAgents();
    const onLoan = await openAndAdd(bob, "Loan");
    await openAndAdd(carol, "Fee");
    assert.equal(sendFirst(onLoan), bob.agentId);
  });

  it("is the agent that last changed the thread's register when no agent answered in it", async () => {
    const { page, bob, carol, scopeId, openAndAdd } = await twoAgents();
    await openAndAdd(bob, "Loan");
    await openAndAdd(carol, "Fee");
    const before = new Set(Object.keys(page.delegation.getView().defaults));
    await page.delegation.askToUpdate(scopeId, ["domain-model"], null);
    await settle();
    const opened = Object.keys(page.delegation.getView().defaults).filter((key) => !before.has(key));
    assert.equal(opened.length, 1);
    assert.equal(page.delegation.getView().defaults[opened[0]!]?.send, carol.agentId);
  });
});

describe("the agent a message opening a thread goes to first", () => {
  it("is the agent that last changed an item of the register the thread is to be on", async () => {
    const { page, bob, carol, scopeId, openAndAdd } = await twoAgents();
    await openAndAdd(bob, "Loan");
    await openAndAdd(carol, "Fee");
    const view = page.delegation.getView();
    assert.equal(firstAgent(view, { scopeId, register: "domain-model", threadId: null }, "send"), carol.agentId);
    // A Review request opening a thread has no latest Review request to follow.
    assert.equal(firstAgent(view, { scopeId, register: "domain-model", threadId: null }, "review"), null);
  });

  it("is the agent that last changed the unit the thread is to be on, when no item of its register changed later", async () => {
    const { page, bob, carol, scopeId, openAndAdd } = await twoAgents();
    await openAndAdd(bob, "Loan");
    const [loan] = Object.keys(page.delegation.getView().lastChanges.items);
    await openAndAdd(carol, "Fee");
    const view = page.delegation.getView();
    // A coverage of Loan in the Needs stage: Loan is Bob's, while nothing in Needs changed.
    assert.equal(firstAgent(view, { scopeId, register: "needs", threadId: null, unitId: `coverage:needs:${loan ?? assert.fail("Loan was not changed.")}` }, "send"), bob.agentId);
    assert.equal(firstAgent(view, { scopeId, register: "needs", threadId: null, unitId: null }, "send"), null);
  });
});
