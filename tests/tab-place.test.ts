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

describe("each page's own place", () => {
  it("shows the module a page asks for, without moving another page", async () => {
    const { first, second, lending, catalog } = await twoPages();
    assert.equal(second.switchModule(catalog), true);
    await settle();
    assert.equal(second.getSnapshot().shownId, catalog);
    assert.equal(first.getSnapshot().shownId, lending);
    assert.equal(first.switchModule(PRODUCT_LEVEL_ID), true);
    assert.equal(first.getSnapshot().shownId, PRODUCT_LEVEL_ID);
    assert.equal(first.switchModule("no such module"), false);
    assert.equal(first.getSnapshot().shownId, PRODUCT_LEVEL_ID);
  });

  it("archives the module another page shows, which then shows another", async () => {
    const { first, second, lending, catalog } = await twoPages();
    second.switchModule(catalog);
    await first.archiveModule(catalog);
    await settle();
    assert.equal(second.switchModule(catalog), false);
    assert.equal(second.getSnapshot().shownId, lending);
    // The last module listed stays.
    await first.archiveModule(lending);
    await settle();
    assert.equal(first.switchModule(lending), true);
  });
});

describe("an agent's scope", () => {
  it("is listed by the workflow state called with none, and needed by a tool that works on one", async () => {
    const { host, first, lending, catalog } = await twoPages();
    const agent = new HostClient(() => linkInProcess(host, { store: false }));
    agent.open();
    agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
    await settle();
    const named = (await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text;
    const agentId = /id is (\w+)/.exec(named)?.[1];
    assert.ok(agentId != null, named);
    await first.agents.answerLetIn(agentId, true);
    await settle();

    const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId })).text) as { scopes: { id: string }[] };
    assert.deepEqual(new Set(scopes.map(({ id }) => id)), new Set([PRODUCT_LEVEL_ID, lending, catalog]));
    await assert.rejects(agent.agents.callAgentTool("get_items", { agentId, register: "domain-model" }), /Pass scope/);
    await agent.agents.callAgentTool("get_items", { agentId, scope: catalog, register: "domain-model" });
  });
});
