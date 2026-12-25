import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { memorySessions, type TemplatesSource } from "../modules/agents";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { importedProject } from "../modules/projects/imported";
import { buildExport, DEFAULT_EXPORT_OPTIONS, NOTHING_EXPORTED_BESIDE } from "../modules/storage";
import { MemoryPersistenceAdapter } from "../modules/storage/persistence";
import { linkInProcess } from "../shared/connection";
import { HostClient, ProjectClient } from "../shared/project-client";
import { ProjectHost } from "../shared/project-host";
import { ProjectSession } from "../shared/project-session";
import { newId } from "../shared/utilities";

const noTemplates = (): TemplatesSource => ({ read: () => [], subscribe: () => () => {}, save: () => {} });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const thing = (name: string) => ({ name, lowercaseName: name.toLowerCase(), plural: `${name}s`, lowercasePlural: `${name.toLowerCase()}s`, description: `A ${name.toLowerCase()}.` });
const CYCLE = "THG-01 depends on THG-02, and THG-02 depends on THG-01: no item may depend on itself, directly or through the items it depends on.";

/** A project with two signed things, Car (THG-01) and Boat (THG-02), Car depending on Boat when `carOnBoat`, and an agent, Bob, let in. */
async function project({ carOnBoat = false }: { carOnBoat?: boolean } = {}) {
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
  page.delegation.setConfirmer(async (request) => [...request.threads.map(({ key }) => key), ...request.notes.map(({ key }) => key)]);
  const { scopes } = JSON.parse((await agent.agents.callAgentTool("get_workflow_state", { agentId: bob })).text) as { scopes: { id: string }[] };
  const scope = scopes[0]!.id;
  const shown = () => page.getSnapshot().store.openableScope(scope)!;
  const [car, boat] = [newId(), newId()];
  await Promise.resolve(shown().writeItems([
    { type: "add", id: car, register: "domain-model", kind: "thing", content: thing("Car"), references: [], dependencies: carOnBoat ? [boat] : [] },
    { type: "add", id: boat, register: "domain-model", kind: "thing", content: thing("Boat"), references: [], dependencies: [] },
  ]));
  await settle();
  for (const id of [boat, car]) {
    await Promise.resolve(shown().sign(id, shown().signingCovers(id)!));
    await settle();
  }
  const call = (name: string, args: object) => agent.agents.callAgentTool(name, { agentId: bob, ...args }).then(({ text }) => text);
  const fingerprint = async (code: string) =>
    (JSON.parse(await call("get_items", { scope, register: "domain-model" })) as { items: { code: string; fingerprint: string }[] }).items.find((item) => item.code === code)!.fingerprint;
  const thread = async () => /Opened thread (\S+)/.exec(await call("open_thread", { scope, register: "domain-model", text: "Link the things." }))?.[1] ?? assert.fail("No thread opened.");
  return { session, page, shown, scope, car, boat, call, fingerprint, thread };
}

describe("a dependency cycle between items", () => {
  it("is refused for an agent's write, naming its items in order, and leaves the project as it was for the next write", async () => {
    const { session, call, fingerprint, scope, thread } = await project();
    const work = await thread();
    const [car, boat] = [await fingerprint("THG-01"), await fingerprint("THG-02")];
    const before = JSON.stringify(session.getSnapshot());
    await assert.rejects(
      call("write_items", { scope, thread: work, changes: [{ action: "change", item: car, dependencies: [boat] }, { action: "change", item: boat, dependencies: [car] }] }),
      (error: Error) => error.message === CYCLE,
    );
    assert.equal(JSON.stringify(session.getSnapshot()), before);
    assert.match(await call("write_items", { scope, thread: work, changes: [{ action: "change", item: car, dependencies: [boat] }] }), /Changed: THG-01/);
    // A mention counts as a dependency, so Boat's text mentioning Car closes the cycle too, named from Boat, which the write changes.
    await assert.rejects(
      call("write_items", { scope, thread: work, changes: [{ action: "change", item: await fingerprint("THG-02"), fields: { description: `A boat, never a [car](item:${await fingerprint("THG-01")}#lowercase-singular).` } }] }),
      (error: Error) => error.message === "THG-02 depends on THG-01, and THG-01 depends on THG-02: no item may depend on itself, directly or through the items it depends on.",
    );
    assert.match(await call("write_items", { scope, thread: work, changes: [{ action: "add", register: "domain-model", kind: "thing", fields: thing("Kite") }] }), /Added: THG-03/);
  });

  it("is refused for the spec owner's write and for bringing back a signed version", async () => {
    const { shown, car, boat } = await project({ carOnBoat: true });
    // The cycle is named from the item the write changes.
    await assert.rejects(Promise.resolve(shown().writeItems([{ type: "change", item: boat, dependencies: [car] }])), (error: Error) => error.message === "THG-02 depends on THG-01, and THG-01 depends on THG-02: no item may depend on itself, directly or through the items it depends on.");
    // Car's signed version depends on Boat; once Car no longer does and Boat depends on Car, bringing Car's signed version back would close the cycle.
    await Promise.resolve(shown().writeItems([{ type: "change", item: car, dependencies: [] }]));
    await settle();
    await Promise.resolve(shown().writeItems([{ type: "change", item: boat, dependencies: [car] }]));
    await settle();
    await assert.rejects(Promise.resolve(shown().restoreSigned(car)), (error: Error) => error.message === CYCLE);
    assert.deepEqual([...shown().storedIndex.get(car)!.item.dependencies], []);
  });

  it("is refused when unparking a thread would close it", async () => {
    const { page, shown, scope, car, boat, call, fingerprint, thread } = await project();
    const work = await thread();
    await call("write_items", { scope, thread: work, changes: [{ action: "change", item: await fingerprint("THG-01"), dependencies: [await fingerprint("THG-02")] }] });
    await settle();
    await page.cascades.parkThreads([{ scopeId: scope, threadId: work }]);
    await settle();
    // Parked, Car no longer depends on Boat, so Boat may depend on Car; Car's parked change would then close the cycle.
    await Promise.resolve(shown().writeItems([{ type: "change", item: boat, dependencies: [car] }]));
    await settle();
    await assert.rejects(page.cascades.unparkThread(scope, work), (error: Error) => error.message === CYCLE);
    assert.deepEqual([...shown().storedIndex.get(car)!.item.dependencies], []);
  });

  it("is refused when importing a file that holds one, naming where it is", () => {
    const store = createProjectStore(blankProjectState(), []);
    store.enableModules("Lending");
    const content = store.listedModules[0]!.content;
    const [car, boat] = [newId(), newId()];
    content.writeItems([
      { type: "add", id: car, register: "domain-model", kind: "thing", content: thing("Car"), references: [], dependencies: [] },
      { type: "add", id: boat, register: "domain-model", kind: "thing", content: thing("Boat"), references: [], dependencies: [car] },
    ]);
    const exported = (state = store.state) => buildExport(state, DEFAULT_EXPORT_OPTIONS, () => NOTHING_EXPORTED_BESIDE);
    assert.doesNotThrow(() => importedProject(exported(), "linked.json"));
    // Car made to depend on Boat in the file itself.
    const edited = JSON.parse(JSON.stringify(store.state)) as unknown;
    const dependOnBoat = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(dependOnBoat);
      else if (node != null && typeof node === "object") {
        const record = node as Record<string, unknown>;
        if (record.id === car && Array.isArray(record.dependencies)) record.dependencies = [boat];
        else Object.values(record).forEach(dependOnBoat);
      }
    };
    dependOnBoat(edited);
    assert.throws(
      () => importedProject(exported(edited as typeof store.state), "cycle.json"),
      (error: Error) => error.message === "cycle.json was not imported, and nothing changed. Its items depend on each other in a cycle:\nLending: THG-01 depends on THG-02, and THG-02 depends on THG-01: no item may depend on itself, directly or through the items it depends on.",
    );
  });
});
