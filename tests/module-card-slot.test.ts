import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";

/** The list of modules, with the product level and one module, rendered with a slot on each card; what opened, by id. */
async function renderList(slot: (scopeId: string) => unknown) {
  const React = await import("react");
  const { act } = await import("react");
  const { createThemedRoot } = await import("./support/themedRoot");
  const { projectContext } = await import("../shared/projectContext");
  const { default: ModulesPage } = await import("../modules/modules/ui/ModulesPage");
  const opened: string[] = [];
  const project = {
    activeProject: { id: "project", name: "Library" },
    modules: [{ id: "lending", name: "Lending", active: true }],
    archivedModules: [],
    shownId: "lending",
    moduleStore: () => null,
    addModule: async () => "added",
    renameModule: async () => undefined,
    archiveModule: async () => undefined,
    bringBackModule: async () => undefined,
    moveModule: async () => undefined,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = await createThemedRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        projectContext.Provider,
        { value: project as never },
        React.createElement(ModulesPage, { onOpen: (id: string) => opened.push(id), onAdded: () => undefined, cardSlot: slot as never }),
      ),
    );
  });
  const click = async (element: Element) => {
    await act(async () => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  };
  return { opened, click, unmount: () => act(async () => root.unmount()) };
}

describe("a card's slot in the list of modules", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("takes a click on what it shows, opening neither the product level nor the module", async () => {
    const React = await import("react");
    const clicked: string[] = [];
    const list = await renderList((scopeId) => React.createElement("button", { "data-slot": scopeId, onClick: () => clicked.push(scopeId) }, "Stop"));
    for (const scopeId of ["product-level", "lending"]) await list.click(document.querySelector(`[data-slot="${scopeId}"]`)!);
    assert.deepEqual(clicked, ["product-level", "lending"]);
    assert.deepEqual(list.opened, []);
    await list.unmount();
  });

  it("takes a click in a dialog it opens, which renders outside the card", async () => {
    const React = await import("react");
    const { Dialog } = await import("@mui/material");
    const clicked: string[] = [];
    const list = await renderList((scopeId) =>
      React.createElement(Dialog, { open: true }, React.createElement("button", { "data-dialog": scopeId, onClick: () => clicked.push(scopeId) }, "Stop the agents")),
    );
    for (const scopeId of ["product-level", "lending"]) await list.click(document.querySelector(`[data-dialog="${scopeId}"]`)!);
    assert.deepEqual(clicked, ["product-level", "lending"]);
    assert.deepEqual(list.opened, []);
    await list.unmount();
  });
});
