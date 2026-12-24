import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { threadKey } from "../modules/cascades";
import type { ConfirmationRequest } from "../modules/delegation";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";

function noTemplates(): TemplatesSource {
  return { read: () => [], subscribe: () => () => {}, save: () => {} };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A project whose agent, let in, opened a thread on the domain model and added an item there, with a Review request of everything sent in that thread to no agent. */
async function requestedReview() {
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
  const named = (await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text;
  const agentId = /id is (\w+)/.exec(named)?.[1] ?? assert.fail(named);
  await page.agents.answerLetIn(agentId, true);
  await settle();
  const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId })).text) as { scopes: { id: string }[] };
  const scopeId = scopes[0]!.id;
  const opened = (await agent.agents.callAgentTool("open_thread", { agentId, scope: scopeId, register: "domain-model", text: "Write the domain." })).text;
  const threadId = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
  await agent.agents.callAgentTool("write_items", { agentId, scope: scopeId, thread: threadId, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] });
  await settle();
  // The spec owner confirms whatever they are asked to, keeping each request.
  const asked: ConfirmationRequest[] = [];
  page.delegation.setConfirmer(async (request) => {
    asked.push(request);
    return [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)];
  });
  await page.delegation.requestReview({ scopeId, register: "domain-model", threadId, of: "everything", covers: { scopeId, registers: ["domain-model"] }, text: "" }, null);
  await settle();
  const view = () => page.delegation.getView();
  const openRequest = () => view().openReviewRequests[threadKey({ scopeId, threadId })];
  const request = openRequest() ?? assert.fail("The thread asks for no review.");
  const waiting = () => view().waiting.find(({ thread }) => thread.id === threadId);
  const messages = async () => (JSON.parse((await agent.agents.callAgentTool("get_thread", { agentId, threadId })).text) as { messages: unknown[] }).messages.length;
  return { page, agent, agentId, scopeId, threadId, request, openRequest, waiting, messages, asked };
}

describe("the open Review request of a thread", () => {
  it("can be given to an agent while the thread no longer waits for one, with no new message", async () => {
    const { page, agentId, scopeId, threadId, request, openRequest, waiting, messages, asked } = await requestedReview();
    await page.delegation.withdrawThread(waiting()!.key);
    await settle();
    assert.equal(waiting(), undefined);
    const before = await messages();
    await assert.rejects(page.delegation.assignReviewRequest(scopeId, threadId, "no-such-message", { agent: agentId }), /not a Review request the thread still asks for a review from/);
    asked.length = 0;
    await page.delegation.assignReviewRequest(scopeId, threadId, request, { agent: agentId });
    await settle();
    // Bob made a change for the thread, so the spec owner was asked to confirm a review of his own work.
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.notes.length, 1);
    assert.equal(waiting()?.holder?.agentId, agentId);
    assert.equal(waiting()?.thread.messageId, request);
    assert.equal(waiting()?.ask.kind, "review");
    assert.equal(await messages(), before);
    assert.equal(openRequest(), request);
  });

  it("stays open when the agent that has it is stopped, and can be given to an agent again", async () => {
    const { page, agentId, scopeId, threadId, request, openRequest, waiting } = await requestedReview();
    await page.delegation.assignThread(waiting()!.key, { agent: agentId });
    await settle();
    assert.equal(waiting()?.holder?.agentId, agentId);
    await assert.rejects(page.delegation.assignReviewRequest(scopeId, threadId, request, { agent: agentId }), /has that thread\. Stop it first\./);
    await page.delegation.stopAgents([waiting()!.key]);
    await settle();
    assert.equal(waiting()?.holder, null);
    assert.equal(openRequest(), request);
    await page.delegation.assignReviewRequest(scopeId, threadId, request, { agent: agentId });
    await settle();
    assert.equal(waiting()?.holder?.agentId, agentId);
  });

  it("can be given to an agent once an undo takes back the Review answer that ended its wait", async () => {
    const { page, agent, agentId, scopeId, threadId, request, openRequest, waiting } = await requestedReview();
    await page.delegation.assignThread(waiting()!.key, { agent: agentId });
    await settle();
    const answered = (await agent.agents.callAgentTool("reply_to_thread", { agentId, threadId, text: "Nothing breaks a rule.", answer: "review" })).text;
    await settle();
    assert.equal(openRequest(), undefined, answered);
    assert.equal(waiting(), undefined);
    await page.undo();
    await settle();
    // The undo brings the request back, while the thread no longer waits for an agent.
    assert.equal(openRequest(), request);
    assert.equal(waiting(), undefined);
    await page.delegation.assignReviewRequest(scopeId, threadId, request, { agent: agentId });
    await settle();
    assert.equal(waiting()?.holder?.agentId, agentId);
  });
});
