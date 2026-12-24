import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import type { StorageTraits } from "../modules/storage/persistence/adapter";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** A storage that holds one project, as the hosted store does. */
class OneProjectStorage extends MemoryPersistenceAdapter {
  override readonly traits: StorageTraits = { singleProject: true, name: "one project" };
}

/** A sessionless coding agent connected to a host, as an agent over the hosted MCP is. */
async function sessionlessAgent(host: ProjectHost) {
  const agent = new HostClient(() => linkInProcess(host, { store: false }));
  agent.open();
  agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
  await settle();
  return agent;
}

/** A host serving `storage` with no page connected, as a project's host is when it has just started. */
function startedHost(storage: OneProjectStorage) {
  const session = new ProjectSession(storage);
  session.start();
  return { session, host: new ProjectHost(session, noTemplates(), memorySessions()) };
}

/** A storage whose project keeps a sessionless coding agent the spec owner let in, with that agent's id. */
async function storageWithLetInAgent() {
  const storage = new OneProjectStorage();
  const { session, host } = startedHost(storage);
  const page = new ProjectClient(() => linkInProcess(host));
  page.open();
  await settle();
  await page.selectProject((await page.createProject("P")).id, "P");
  const agent = await sessionlessAgent(host);
  const id = /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name: "Ann" })).text)?.[1] ?? assert.fail("Ann got no id.");
  await page.agents.answerLetIn(id, true);
  await settle();
  await session.flush();
  session.dispose();
  return { storage, id };
}

describe("an agent calling a host that has just started", () => {
  it("is known by its id on its first call, with no page open", async () => {
    const { storage, id } = await storageWithLetInAgent();
    const { session, host } = startedHost(storage);
    const agent = await sessionlessAgent(host);
    assert.match((await agent.agents.callAgentTool("get_workflow_state", { agentId: id })).text, /scopes/);
    assert.equal(session.getSnapshot().status, "ready");
  });

  it("stays let in when it names itself again by its id as its first call", async () => {
    const { storage, id } = await storageWithLetInAgent();
    const { host } = startedHost(storage);
    const agent = await sessionlessAgent(host);
    assert.match((await agent.agents.callAgentTool("name_yourself", { name: "Ann", agentId: id })).text, /let you in already/);
  });

  it("asks the spec owner about a name a kept agent has when another agent's first call takes it", async () => {
    const { storage } = await storageWithLetInAgent();
    const { host } = startedHost(storage);
    const agent = await sessionlessAgent(host);
    assert.match((await agent.agents.callAgentTool("name_yourself", { name: "Ann" })).text, /not connected now has the name/);
  });
});
