import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";
import type { ThreadReviewView } from "../modules/delegation/host";

/**
 * The module the Review panel of thread "t" of "Catalog" chooses at first,
 * by its name, while the page shows "Lending" and the thread's changes hold
 * work in both, the thread opened from `openedFrom`, or from no module.
 */
async function firstModule(openedFrom: "lending" | "catalog" | null): Promise<string> {
  const React = await import("react");
  const { act } = await import("react");
  const { createThemedRoot } = await import("./support/themedRoot");
  const { threadKey } = await import("../modules/cascades");
  const { blankProjectState, createProjectStore } = await import("../modules/modules");
  const { agentsContext } = await import("../modules/agents/ui/context");
  const { delegationContext, openedFromContext } = await import("../modules/delegation/ui/context");
  const { ReviewRequestButton } = await import("../modules/delegation/ui/ReviewRequest");
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const catalog = project.addModule("Catalog");
  const lending = project.listedModules.find(({ id }) => id !== catalog)!.id;
  const ids = { lending, catalog };
  const stores = Object.fromEntries(project.listedModules.map(({ id, content }) => [id, content]));
  const review: ThreadReviewView = {
    answered: false,
    held: true,
    parts: [
      { scopeId: lending, register: "requirements", units: 2, changed: 0, takers: [] },
      { scopeId: catalog, register: "requirements", units: 3, changed: 0, takers: [] },
    ],
    changers: [],
  };
  const view = { threadReviews: { [threadKey({ scopeId: catalog, threadId: "t" })]: review }, defaults: {}, scopeAgents: {}, startedIn: {}, workingOn: {}, reviewRequestOwnWork: {} };
  const delegation = {
    view,
    scopes: [
      { id: lending, name: "Lending" },
      { id: catalog, name: "Catalog" },
    ],
    scopeStore: (id: string) => stores[id] ?? null,
    shownScopeId: lending,
  };
  const agents = { view: { agents: [], templates: [] } };
  const button = React.createElement(ReviewRequestButton, { scopeId: catalog, register: "requirements", threadId: "t", of: "everything", label: "Ask to review" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = await createThemedRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        delegationContext.Provider,
        { value: delegation as never },
        React.createElement(agentsContext.Provider, { value: agents as never }, openedFrom == null ? button : React.createElement(openedFromContext.Provider, { value: ids[openedFrom] }, button)),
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

  it("is the module the thread was opened from, though the page shows another", async () => {
    assert.equal(await firstModule("catalog"), "Catalog");
    assert.equal(await firstModule("lending"), "Lending");
  });

  it("is the module the page shows when the thread was opened from no module", async () => {
    assert.equal(await firstModule(null), "Lending");
  });
});
