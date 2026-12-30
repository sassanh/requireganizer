import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import type { Group } from "../modules/cascades/ui/GoingThrough";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";
import { newId } from "../shared/utilities";
import { registerDomGlobals } from "./support/domGlobals";

const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The page's parts read here, loaded once the DOM globals are in place. */
async function pageParts() {
  const { lockFor } = await import("../modules/cascades/ui/CascadesWorkflowSlots");
  const { withKept, sameGroup, signedAsItIs } = await import("../modules/cascades/ui/GoingThrough");
  const { itemEditAllowed, threadAllowed } = await import("../modules/workflow/ui/slots");
  return { lockFor, withKept, sameGroup, signedAsItIs, itemEditAllowed, threadAllowed };
}

describe("going through a cascade", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("lets the spec owner sign and edit what the cascade holds, an edit joining it, and nothing outside it", async () => {
    const { lockFor, itemEditAllowed, threadAllowed, signedAsItIs } = await pageParts();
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
    const bob = /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text)?.[1] ?? assert.fail("Bob got no id.");
    await page.agents.answerLetIn(bob, true);
    await settle();
    const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text) as { scopes: { id: string }[] };
    const scope = scopes[0]!.id;
    const shown = () => page.getSnapshot().store.openableScope(scope)!;

    // The spec owner's own signed item, which no cascade holds.
    const book = newId();
    await Promise.resolve(shown().writeItems([{ type: "add", id: book, register: "domain-model", kind: "thing", content: { name: "Book", lowercaseName: "book", plural: "Books", lowercasePlural: "books", description: "A book." }, references: [], dependencies: [] }]));
    await settle();
    await Promise.resolve(shown().sign(book, shown().signingCovers(book)!));
    await settle();

    // An agent's thread adds a loan, which its cascade holds.
    const opened = (await agent.agents.callAgentTool("open_thread", { agentId: bob, scope, register: "domain-model", text: "Write the domain." })).text;
    const work = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
    await agent.agents.callAgentTool("write_items", { agentId: bob, scope, thread: work, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." } }] });
    await settle();
    const loan = shown().registerUnits("domain-model").find(({ unitId }) => unitId !== book)!.unitId;
    const holds = () => page.cascades.getView().holds;
    assert.equal(holds()[loan]?.threadId, work);

    // Nothing gone through, nothing is locked.
    assert.equal(lockFor(null, holds, []), null);

    // Going through the cascade: its loan can be signed and edited, the book cannot, and messages go only to its thread.
    const lock = lockFor({ scopeId: scope, threadId: work }, holds, [])!;
    assert.equal(lock.signable(loan), true);
    assert.equal(itemEditAllowed(lock, loan), true);
    assert.equal(lock.signable(book), false);
    assert.equal(itemEditAllowed(lock, book), false);
    assert.equal(threadAllowed(lock, work), true);
    assert.equal(threadAllowed(lock, "another"), false);
    assert.equal(threadAllowed(lock, null), false);

    // The spec owner's edit of the loan joins the same cascade, which still holds it.
    await Promise.resolve(shown().writeItems([{ type: "change", item: loan, content: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan of a book." } }]));
    await settle();
    const cascade = page.cascades.getView().cascades.find(({ threadId }) => threadId === work) ?? assert.fail("The thread has no cascade.");
    assert.deepEqual(cascade.changed, [loan]);
    const reasons = await page.cascades.readCascadeReasons(scope, work);
    assert.deepEqual(reasons.changes.find(({ itemId }) => itemId === loan)?.changes.map(({ by }) => by.kind), ["agent", "spec owner"]);
    assert.equal(holds()[loan]?.threadId, work);
    assert.equal(lock.signable(loan), true);

    // Signed, the loan is held no more: signed as it is, and no longer open to signing or editing while going through.
    assert.equal(signedAsItIs(shown().unitState(loan)!), false);
    await Promise.resolve(shown().sign(loan, shown().signingCovers(loan)!));
    await settle();
    assert.equal(holds()[loan], undefined);
    assert.equal(signedAsItIs(shown().unitState(loan)!), true);
    assert.equal(lock.signable(loan), false);
    assert.equal(itemEditAllowed(lock, loan), false);
  });

  it("keeps each unit the group gone through has shown in place until another group is chosen", async () => {
    const { withKept, sameGroup } = await pageParts();
    const rank = new Map(["a", "b", "c", "d"].map((unitId, at) => [unitId, at]));
    const group = (id: string, unitIds: string[]): Group => ({ id, label: id, section: "units", unitIds });
    const kept = group("held", ["a", "b", "c"]);

    // B signed meanwhile: the cascade no longer counts it, but the group keeps it where it was.
    const now = withKept([group("changed", ["a"]), group("held", ["a", "c"]), group("all", ["a", "c"])], kept, rank);
    assert.deepEqual(now.find(({ id }) => id === "held")?.unitIds, ["a", "b", "c"]);
    assert.deepEqual(now.find(({ id }) => id === "all")?.unitIds, ["a", "c"]);

    // A unit joining the group takes its place in the order the spec shows them.
    assert.deepEqual(withKept([group("held", ["d", "a"])], group("held", ["a", "c"]), rank)[0]?.unitIds, ["a", "c", "d"]);

    // Every unit signed: the group stays, before the All group.
    const signed = withKept([group("changed", ["a"]), group("all", ["a"])], kept, rank);
    assert.deepEqual(signed.map(({ id }) => id), ["changed", "held", "all"]);
    assert.deepEqual(signed[1]?.unitIds, ["a", "b", "c"]);

    // No group kept, such as once another is chosen: the groups are as the cascade gives them.
    assert.deepEqual(withKept([group("held", ["a"])], null, rank), [group("held", ["a"])]);

    assert.equal(sameGroup(kept, group("held", ["a", "b", "c"])), true);
    assert.equal(sameGroup(kept, group("held", ["a", "c"])), false);
    assert.equal(sameGroup(kept, group("changed", ["a", "b", "c"])), false);
    assert.equal(sameGroup(null, null), true);
  });

  it("keeps the Signable group and the thread's count of what is signable to the units the spec owner can sign now: a signed unit leaves them, and a unit that becomes signable joins them", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { observer } = await import("mobx-react-lite");
    const { cascadesContext, useCascades } = await import("../modules/cascades/ui/context");
    const { useCascadeGroups, withKept, SIGNABLE_GROUP, signableHeld } = await import("../modules/cascades/ui/GoingThrough");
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
    const bob = /id is (\w+)/.exec((await agent.agents.callAgentTool("name_yourself", { name: "Bob" })).text)?.[1] ?? assert.fail("Bob got no id.");
    await page.agents.answerLetIn(bob, true);
    await settle();
    const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text) as { scopes: { id: string }[] };
    const scope = scopes[0]!.id;
    const shown = () => page.getSnapshot().store.openableScope(scope)!;

    // An agent's thread adds a book and a loan depending on it: the loan can be signed only once the book is.
    const opened = (await agent.agents.callAgentTool("open_thread", { agentId: bob, scope, register: "domain-model", text: "Write the domain." })).text;
    const work = /Opened thread (\S+)/.exec(opened)?.[1] ?? assert.fail(opened);
    const written = (await agent.agents.callAgentTool("write_items", {
      agentId: bob,
      scope,
      thread: work,
      changes: [
        { action: "add", register: "domain-model", kind: "thing", fields: { name: "Book", lowercaseName: "book", plural: "Books", lowercasePlural: "books", description: "A book." } },
        { action: "add", register: "domain-model", kind: "thing", fields: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "A loan." }, dependencies: ["change:1"] },
      ],
    })).text;
    await settle();
    const units = shown().registerUnits("domain-model").map(({ unitId }) => unitId);
    const book = units.find((unitId) => shown().codeOf(unitId) === "THG-01") ?? assert.fail(written);
    const loan = units.find((unitId) => shown().codeOf(unitId) === "THG-02") ?? assert.fail(written);

    // The page as it goes through the thread's cascade with the Signable group chosen, as the page keeps it, reading the cascades again as they change.
    let groups: ReturnType<typeof useCascadeGroups> = [];
    /** What the thread's header counts as signable, as it reads the cascades. */
    let counted: string[] = [];
    let kept: ReturnType<typeof useCascadeGroups>[number] | null = null;
    const Probe = () => {
      groups = useCascadeGroups({ scopeId: scope, threadId: work }, kept);
      counted = signableHeld(useCascades(), { scopeId: scope, threadId: work });
      return null;
    };
    const Page = observer(function Page() {
      const value = { client: page.cascades, view: page.cascades.getView(), scopes: [{ id: scope, name: null }], scopeStore: page.moduleStore, askToUnpark: null, sendInThread: null, askToReview: null, whyNotAsk: null, autoAssign: null };
      return React.createElement(cascadesContext.Provider, { value }, React.createElement(Probe));
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(React.createElement(Page)));
    const signable = () => groups.find(({ id }) => id === SIGNABLE_GROUP)?.unitIds;
    assert.deepEqual(signable(), [book]);
    assert.deepEqual(counted, [book]);
    kept = groups.find(({ id }) => id === SIGNABLE_GROUP)!;

    // The book signed: it leaves the group, and the loan, now signable, joins it.
    await act(async () => {
      await Promise.resolve(shown().sign(book, shown().signingCovers(book)!));
      await settle();
    });
    assert.deepEqual(signable(), [loan]);
    assert.deepEqual(counted, [loan]);

    // The loan signed too: the group, still chosen, stays with nothing in it.
    kept = groups.find(({ id }) => id === SIGNABLE_GROUP)!;
    await act(async () => {
      await Promise.resolve(shown().sign(loan, shown().signingCovers(loan)!));
      await settle();
    });
    assert.deepEqual(signable(), []);
    assert.deepEqual(counted, []);
    await act(async () => root.unmount());

    // Kept in place, the Signable group holds only what is signable now: nothing of what it showed stays.
    const group = (id: string, unitIds: string[]) => ({ id, label: id, section: "units" as const, unitIds });
    const rank = new Map(["a", "b", "c"].map((unitId, at) => [unitId, at]));
    assert.deepEqual(withKept([group(SIGNABLE_GROUP, ["c"]), group("all", ["a", "c"])], group(SIGNABLE_GROUP, ["b"]), rank)[0]?.unitIds, ["c"]);
    assert.deepEqual(withKept([group("all", ["a"])], group(SIGNABLE_GROUP, ["b"]), rank), [group(SIGNABLE_GROUP, []), group("all", ["a"])]);
  });
});
