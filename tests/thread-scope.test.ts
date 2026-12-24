import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { PRODUCT_LEVEL_ID } from "../modules/modules";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A host with a project open in two pages, with modules on: "Lending", then "Catalog". */
async function twoPages() {
  const session = new ProjectSession(new MemoryPersistenceAdapter());
  session.start();
  const host = new ProjectHost(session, noTemplates(), memorySessions());
  const open = async (id?: string): Promise<{ page: ProjectClient; id: string }> => {
    const page = new ProjectClient(() => linkInProcess(host));
    page.open();
    await settle();
    const projectId = id ?? (await page.createProject("P")).id;
    await page.selectProject(projectId, "P");
    return { page, id: projectId };
  };
  const first = await open();
  await first.page.enableModules("Lending");
  const lending = first.page.getSnapshot().shownId;
  const catalog = await first.page.addModule("Catalog");
  await settle();
  const second = await open(first.id);
  return { host, first: first.page, second: second.page, lending, catalog };
}

describe("a tool that names a thread", () => {
  it("works on the thread's own module and takes no scope", async () => {
    const { host, first, catalog } = await twoPages();
    const agent = new HostClient(() => linkInProcess(host, { store: false }));
    agent.open();
    agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
    await settle();
    const named = (await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text;
    const agentId = /id is (\w+)/.exec(named)?.[1];
    assert.ok(agentId != null, named);
    await first.agents.answerLetIn(agentId, true);
    await settle();

    const tools = await agent.agents.listAgentTools();
    const takesScope = (name: string) => Object.hasOwn((tools.find((tool) => tool.name === name)!.inputSchema as { properties: Record<string, unknown> }).properties, "scope");
    for (const name of ["get_thread", "reply_to_thread", "continue_thread", "request_parking", "get_parked_changes", "unpark_thread"]) assert.equal(takesScope(name), false, name);
    assert.equal(takesScope("get_items"), true);

    const opened = (await agent.agents.callAgentTool("open_thread", { agentId, scope: catalog, register: "domain-model", text: "Write the domain." })).text;
    const thread = /Opened thread (\S+) /.exec(opened)?.[1];
    assert.ok(thread != null, opened);
    const read = JSON.parse((await agent.agents.callAgentTool("get_thread", { agentId, threadId: thread })).text) as { messages: unknown[] };
    assert.equal(read.messages.length, 1);
    const replied = (await agent.agents.callAgentTool("reply_to_thread", { agentId, threadId: thread, text: "Nothing to change." })).text;
    assert.match(replied, /answering the thread/);
    await assert.rejects(agent.agents.callAgentTool("get_thread", { agentId, threadId: "no-such-thread" }), /There is no thread no-such-thread\./);
    await assert.rejects(agent.agents.callAgentTool("reply_to_thread", { agentId, threadId: "no-such-thread", text: "Hello." }), /There is no thread no-such-thread\./);
  });
});
