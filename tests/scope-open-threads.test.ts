import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";

/** A thread as the hook reads it: open or resolved, with one message at `at`. */
const thread = (id: string, at: string, resolved = false) => ({ id, register: "requirements", unitId: null, messages: [{ id: `${id}-m`, at }], resolution: resolved ? { at } : null });

/**
 * The open threads `useScopeOpenThreads` lists for `scopeId`, by key, in a
 * project where the product level holds the unit "u-product" and a thread
 * "p1", and the module "lending" holds the unit "u-lending" and the threads
 * "l1" (open) and "l2" (resolved), with the units each cascade holds.
 */
async function openThreadsOf(scopeId: string, holds: Record<string, { scopeId: string; threadId: string; label: string }>): Promise<string[]> {
  const React = await import("react");
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { delegationContext } = await import("../modules/delegation/ui/context");
  const { cascadesContext } = await import("../modules/cascades/ui/context");
  const { useScopeOpenThreads } = await import("../modules/delegation/ui/ThreadList");
  const stores: Record<string, { threads: unknown[]; unitState: (unitId: string) => unknown }> = {
    "product-level": { threads: [thread("p1", "2026-12-17T01:00:00Z")], unitState: (unitId) => (unitId === "u-product" ? {} : null) },
    lending: { threads: [thread("l1", "2026-12-17T02:00:00Z"), thread("l2", "2026-12-17T00:00:00Z", true)], unitState: (unitId) => (unitId === "u-lending" ? {} : null) },
  };
  const scopeStore = (id: string) => (stores[id] ?? null) as never;
  const delegation = { scopes: [{ id: "product-level", name: null }, { id: "lending", name: "Lending" }], scopeStore };
  const cascades = { view: { holds }, scopeStore };
  let listed: string[] = [];
  function Probe() {
    listed = useScopeOpenThreads(scopeId).map(({ key }) => key);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        delegationContext.Provider,
        { value: delegation as never },
        React.createElement(cascadesContext.Provider, { value: cascades as never }, React.createElement(Probe)),
      ),
    );
  });
  await act(async () => root.unmount());
  return listed;
}

describe("the open threads of a module or the product level", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("are the threads opened in it that are still open", async () => {
    assert.deepEqual(await openThreadsOf("lending", {}), ["lending l1"]);
  });

  it("take in a thread of another place whose cascade holds a unit in it, after the threads opened earlier", async () => {
    const held = { "u-lending": { scopeId: "product-level", threadId: "p1", label: "Lending rules" } };
    assert.deepEqual(await openThreadsOf("lending", held), ["product-level p1", "lending l1"]);
    // It holds nothing in the product level beyond its own thread.
    assert.deepEqual(await openThreadsOf("product-level", held), ["product-level p1"]);
  });

  it("take in a thread holding a unit in it only while that thread is open", async () => {
    const held = { "u-product": { scopeId: "lending", threadId: "l2", label: "Old" } };
    assert.deepEqual(await openThreadsOf("product-level", held), ["product-level p1"]);
  });
});
