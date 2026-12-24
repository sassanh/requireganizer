import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page with a project open, and a way to connect coding agents to it, with a session or sessionless. */
async function project() {
  const session = new ProjectSession(new MemoryPersistenceAdapter());
  session.start();
  const host = new ProjectHost(session, noTemplates(), memorySessions());
  const page = new ProjectClient(() => linkInProcess(host));
  page.open();
  await settle();
  await page.selectProject((await page.createProject("P")).id, "P");
  const connectAgent = async (agentSession: string | null) => {
    const agent = new HostClient(() => linkInProcess(host, { store: false }));
    agent.open();
    agent.agents.actAsCodingAgent(
      { session: agentSession, sessionId: agentSession, details: { tool: "test", toolVersion: null, host: null, sessionless: agentSession == null, reachable: false } },
      true,
    );
    await settle();
    return agent;
  };
  const view = (agentId: string) => page.agents.getView().agents.find(({ id }) => id === agentId) ?? assert.fail("No such agent.");
  return { page, connectAgent, view };
}

describe("disconnecting a coding agent", () => {
  it("ends its session's connection and has the spec owner let it in again when it connects again", async () => {
    const { page, connectAgent, view } = await project();
    const agent = await connectAgent("session-a");
    await agent.agents.callAgentTool("name_yourself", { name: "Ann" });
    const agentId = page.agents.getView().agents.find(({ name }) => name === "Ann")?.id ?? assert.fail("Ann is not listed.");
    await page.agents.answerLetIn(agentId, true);
    await settle();
    assert.equal(view(agentId).letIn, true);

    await page.agents.disconnectAgent(agentId);
    await settle(5);
    assert.equal(view(agentId).connected, false);
    assert.equal(view(agentId).name, "Ann");
    assert.equal(view(agentId).archived, false);
    // Its client connects again, as after a lost connection, and the spec owner is asked whether to let it in.
    await settle(700);
    assert.equal(view(agentId).connected, true);
    assert.equal(view(agentId).letIn, false);
    assert.equal(view(agentId).askingToLetIn, true);
    await assert.rejects(agent.agents.callAgentTool("get_workflow_state", {}), /not let you in yet/);
    await page.agents.answerLetIn(agentId, true);
    await settle();
    assert.match((await agent.agents.callAgentTool("get_workflow_state", {})).text, /scopes/);
  });

  it("takes a sessionless agent out of its connection, which still serves the others, until it names itself again and is let in", async () => {
    const { page, connectAgent, view } = await project();
    const agent = await connectAgent(null);
    const idOf = async (name: string) => /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name })).text)?.[1] ?? assert.fail(`${name} got no id.`);
    const bob = await idOf("Bob");
    const cat = await idOf("Cat");
    await page.agents.answerLetIn(bob, true);
    await page.agents.answerLetIn(cat, true);
    await settle();

    await page.agents.disconnectAgent(bob);
    await settle();
    assert.equal(view(bob).connected, false);
    assert.equal(view(bob).letIn, false);
    assert.equal(view(cat).connected, true);
    assert.match((await agent.agents.callAgentTool("get_workflow_state", { agentId: cat })).text, /scopes/);
    await assert.rejects(agent.agents.callAgentTool("get_workflow_state", { agentId: bob }), /has not let you in/);
    assert.match((await agent.agents.callAgentTool("name_yourself", { name: "Bob", agentId: bob })).text, /asked whether to let you in/);
    await settle();
    assert.equal(view(bob).askingToLetIn, true);
    await page.agents.answerLetIn(bob, true);
    await settle();
    assert.match((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text, /scopes/);
  });

  it("is refused for an agent that is not connected", async () => {
    const { page, connectAgent } = await project();
    const agent = await connectAgent(null);
    const bob = /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text)?.[1] ?? assert.fail("Bob got no id.");
    await page.agents.disconnectAgent(bob);
    await assert.rejects(page.agents.disconnectAgent(bob), /is not connected/);
  });
});
