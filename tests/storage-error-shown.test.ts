import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { UserFacingError } from "../shared/lib/errors";
import { PROJECT_SAVE_ERROR_MESSAGE, ProjectStorageError } from "../shared/lib/projectStorage";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a storage error on the page", () => {
  it("shows the save notice when archiving an agent cannot be stored", async () => {
    const adapter = new MemoryPersistenceAdapter();
    let failing = false;
    // Stores beside values on its own, as the hosted store does, failing on demand.
    adapter.record.writeBeside = () => {
      if (failing) throw new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, new Error("Exceeded the store's daily writes."));
    };
    const session = new ProjectSession(adapter);
    session.start();
    const host = new ProjectHost(session, noTemplates(), memorySessions());
    const page = new ProjectClient(() => linkInProcess(host));
    page.open();
    const project = await page.createProject("P");
    await page.selectProject(project.id, "P");
    // The spec owner confirms whatever archiving concerns.
    page.delegation.setConfirmer(async ({ threads, notes }) => [...threads.map(({ key }) => key), ...notes.map(({ key }) => key)]);

    const agent = new HostClient(() => linkInProcess(host, { store: false }));
    agent.open();
    agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
    await settle();
    const named = (await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text;
    const agentId = /id is (\w+)/.exec(named)?.[1];
    assert.ok(agentId != null, named);

    failing = true;
    const logged = mock.method(console, "error", () => {});
    try {
      const failure = await page.agents.archiveAgent(agentId).then(() => null, (error: unknown) => error);
      assert.ok(failure instanceof UserFacingError, String(failure));
      assert.equal(failure.message, "Changes could not be saved in memory. Export the project to avoid losing work.");
      // The cause stays in the log, for whoever reads it.
      assert.ok(logged.mock.calls.some(({ arguments: [, error] }) => error instanceof ProjectStorageError));
    } finally {
      logged.mock.restore();
    }
  });
});
