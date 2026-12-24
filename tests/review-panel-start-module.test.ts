import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";
import type { ThreadReviewView } from "../modules/delegation/host";

type Name = "lending" | "catalog" | "billing";

/**
 * The module the Review panel of thread "t" of "Catalog", asking to review
 * what changed, chooses at first, by its name, while the page shows `shown`
 * and the thread's changes hold units in each of `held`, in that order, of
 * which those of `changed` changed since it was last reviewed.
 */
async function firstModule(shown: Name, held: readonly Name[], changed: readonly Name[]): Promise<string> {
  const React = await import("react");
  const { act } = await import("react");
  const { createThemedRoot } = await import("./support/themedRoot");
  const { threadKey } = await import("../modules/cascades");
  const { blankProjectState, createProjectStore } = await import("../modules/modules");
  const { agentsContext } = await import("../modules/agents/ui/context");
  const { delegationContext } = await import("../modules/delegation/ui/context");
  const { ReviewRequestButton } = await import("../modules/delegation/ui/ReviewRequest");
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const catalog = project.addModule("Catalog");
  const billing = project.addModule("Billing");
  const lending = project.listedModules.find(({ id }) => id !== catalog && id !== billing)!.id;
  const ids = { lending, catalog, billing };
  const stores = Object.fromEntries(project.listedModules.map(({ id, content }) => [id, content]));
  const review: ThreadReviewView = {
    answered: true,
    held: true,
    parts: held.map((name) => ({ scopeId: ids[name], register: "requirements", units: 2, changed: changed.includes(name) ? 1 : 0, givers: [], takers: [] })),
    changers: [],
  };
  const view = { threadReviews: { [threadKey({ scopeId: catalog, threadId: "t" })]: review }, defaults: {}, scopeAgents: {}, startedIn: {}, workingOn: {}, reviewRequestOwnWork: {} };
  const delegation = {
    view,
    scopes: [
      { id: lending, name: "Lending" },
      { id: catalog, name: "Catalog" },
      { id: billing, name: "Billing" },
    ],
    scopeStore: (id: string) => stores[id] ?? null,
    shownScopeId: ids[shown],
  };
  const agents = { view: { agents: [], templates: [] } };
  const button = React.createElement(ReviewRequestButton, { scopeId: catalog, register: "requirements", threadId: "t", of: "what changed", label: "Ask to review" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = await createThemedRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        delegationContext.Provider,
        { value: delegation as never },
        React.createElement(agentsContext.Provider, { value: agents as never }, button),
      ),
    );
  });
  await act(async () => [...container.querySelectorAll("button")].find((each) => each.textContent === "Ask to review")!.click());
  const chosen = [...document.body.querySelectorAll("[role=combobox]")].map((each) => each.textContent ?? "");
  await act(async () => root.unmount());
  container.remove();
  return chosen[0] ?? assert.fail("The panel shows no module.");
}

describe("the module the Review panel of a thread chooses at first", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("is the module the page shows while the thread's changes hold something to review there", async () => {
    assert.equal(await firstModule("lending", ["catalog", "lending"], ["catalog", "lending"]), "Lending");
    assert.equal(await firstModule("catalog", ["lending", "catalog"], ["lending", "catalog"]), "Catalog");
  });

  it("is else the first module of its list with something to review, in the list's order", async () => {
    // The page shows Lending, which holds nothing changed; Catalog, first in the list, holds nothing changed either.
    assert.equal(await firstModule("lending", ["catalog", "billing", "lending"], ["billing"]), "Billing");
    // The page shows a module the thread's changes hold nothing in.
    assert.equal(await firstModule("lending", ["billing", "catalog"], ["billing", "catalog"]), "Billing");
  });

  it("is the first module of its list while none holds anything to review", async () => {
    assert.equal(await firstModule("lending", ["catalog", "lending"], []), "Catalog");
  });
});
