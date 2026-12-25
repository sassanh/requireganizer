import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { memoryFiles } from "../modules/storage/persistence/memoryFiles";
import { type HostedSqlStorage, SqlPersistenceAdapter } from "../modules/storage/persistence/sqlAdapter";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A host's SQL storage on SQLite in memory, counting the rows each statement writes, as a host bills them, by table and, for a record part, by value. */
function countedStorage() {
  const db = new DatabaseSync(":memory:");
  const written = new Map<string, number>();
  const storage: HostedSqlStorage = {
    sql: {
      exec(query, ...bindings) {
        if (bindings.length === 0 && !/^\s*SELECT/i.test(query)) {
          db.exec(query);
          return [];
        }
        const statement = db.prepare(query);
        if (/^\s*SELECT/i.test(query)) return statement.all(...(bindings as SQLInputValue[])) as never;
        const { changes } = statement.run(...(bindings as SQLInputValue[]));
        const table = /(?:INTO|FROM|UPDATE)\s+(\w+)/i.exec(query)?.[1] ?? "";
        const key = table === "record_part" ? `${table} ${String(bindings[0])}` : table;
        written.set(key, (written.get(key) ?? 0) + Number(changes));
        return [];
      },
    },
    transactionSync(work) {
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  /** The rows written since the last call, by table. */
  const take = (): Map<string, number> => {
    const taken = new Map(written);
    written.clear();
    return taken;
  };
  return { storage, take };
}

const total = (rows: ReadonlyMap<string, number>): number => [...rows.values()].reduce((sum, count) => sum + count, 0);

/** A coding agent connected to a host and named; with `agentId`, the agent it was before. */
async function connectedAgent(host: ProjectHost, agentId?: string): Promise<{ agent: HostClient; agentId: string }> {
  const agent = new HostClient(() => linkInProcess(host, { store: false }));
  agent.open();
  agent.agents.actAsCodingAgent({ session: null, sessionId: null, details: { tool: "test", toolVersion: null, host: null, sessionless: true, reachable: false } }, true);
  await settle();
  const named = (await agent.agents.callAgentTool("name_yourself", agentId == null ? { name: "Bob" } : { name: "Bob", agentId })).text;
  const id = /id is (\w+)/.exec(named)?.[1];
  assert.ok(id != null, named);
  return { agent, agentId: id };
}

/** A host on a host's SQL with its project open: the one by `projectId`, or one it makes. */
async function openHost(storage: HostedSqlStorage, projectId?: string): Promise<{ host: ProjectHost; page: ProjectClient; projectId: string }> {
  const session = new ProjectSession(new SqlPersistenceAdapter(storage, { files: memoryFiles() }));
  session.start();
  const host = new ProjectHost(session, noTemplates(), memorySessions());
  const page = new ProjectClient(() => linkInProcess(host));
  page.open();
  await settle();
  const id = projectId ?? (await page.createProject("P")).id;
  await page.selectProject(id, "P");
  return { host, page, projectId: id };
}

/** A project on a host's SQL whose agent, let in, has a thread on the domain model and changes one item there, each change's description `size` characters long. */
async function projectWithAgent(storage: HostedSqlStorage) {
  const { host, page, projectId } = await openHost(storage);
  let { agent, agentId } = await connectedAgent(host);
  await page.agents.answerLetIn(agentId, true);
  await settle();
  // Called with no scope, the workflow state lists the scopes; the project has one, as it has no modules.
  const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId })).text) as { scopes: { id: string }[] };
  assert.equal(scopes.length, 1);
  const scope = scopes[0]!.id;
  const opened = (await agent.agents.callAgentTool("open_thread", { agentId, scope, register: "domain-model", text: "Write the domain." })).text;
  const thread = /Opened thread (\S+)/.exec(opened)?.[1];
  assert.ok(thread != null, opened);
  const added = (await agent.agents.callAgentTool("write_items", { agentId, scope, thread, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] })).text;
  let fingerprint = /fingerprint (\w+)/.exec(added)?.[1] ?? assert.fail(added);
  let changes = 0;
  const change = async (size: number): Promise<void> => {
    changes += 1;
    const description = `${changes} `.repeat(size).slice(0, size);
    const written = (await agent.agents.callAgentTool("write_items", { agentId, scope, thread, changes: [{ action: "change", item: fingerprint, fields: { description } }] })).text;
    fingerprint = /fingerprint (\w+)/.exec(written)?.[1] ?? assert.fail(written);
    await settle();
  };
  /** Open the project again in a host of its own, as a host started anew does, the agent connecting to it again. */
  const reopen = async (): Promise<void> => {
    const opened = await openHost(storage, projectId);
    ({ agent } = await connectedAgent(opened.host, agentId));
  };
  return { change, reopen };
}

/** The rows the last of `count` changes of an item `size` characters long writes, by table. */
async function rowsOfChange(size: number, count: number): Promise<Map<string, number>> {
  const { storage, take } = countedStorage();
  const { change } = await projectWithAgent(storage);
  for (let n = 1; n < count; n += 1) await change(size);
  take();
  await change(size);
  return take();
}

describe("a change in the hosted store", () => {
  it("writes the same rows however large its thread's cascade has grown", async () => {
    const small = await rowsOfChange(2_000, 30);
    // 30 versions of 50,000 characters: a cascade of about 1.5M characters, more than one row of a part holds.
    const large = await rowsOfChange(50_000, 30);
    assert.deepEqual(large, small);
    // The cascade's head, the new write and the new version.
    assert.equal(large.get("record_part cascades"), 3);
    assert.ok(total(large) <= 20, `${total(large)} rows`);
  });

  it("writes no more of the cascade once the project is opened again", async () => {
    const { storage, take } = countedStorage();
    const { change, reopen } = await projectWithAgent(storage);
    for (let n = 0; n < 5; n += 1) await change(2_000);
    await reopen();
    take();
    await change(2_000);
    // What was read back is stored as it was read, so only what the change adds is written.
    assert.equal(take().get("record_part cascades"), 3);
  });

  it("rewrites a part in its rows rather than removing and adding them", async () => {
    const rows = await rowsOfChange(2_000, 3);
    // The delegation record's writers, one part, take one row however often they are rewritten.
    assert.equal(rows.get("record_part delegation"), 1);
  });
});
