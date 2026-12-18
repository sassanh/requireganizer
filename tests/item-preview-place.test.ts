import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { blankProjectState, createProjectStore } from "../modules/modules";
import { newId } from "../shared/utilities";
import { registerDomGlobals } from "./support/domGlobals";

const hover = (element: Element) => element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
const rest = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("an item's preview", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("reads the items its text mentions in the chip's module, wherever the page's preview is, even outside every module", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { default: InModule } = await import("../shared/components/InModule");
    const { ItemChip, ItemPreviewProvider } = await import("../modules/workflow/ui");
    const project = createProjectStore(blankProjectState(), []);
    project.enableModules("Lending");
    const content = project.listedModules[0]!.content;
    const scopeId = project.idOf(content);
    const borrower = newId();
    const loan = newId();
    const thing = (id: string, name: string, description: string) => ({ type: "add" as const, id, register: "domain-model", kind: "thing", content: { name, lowercaseName: name.toLowerCase(), plural: `${name}s`, lowercasePlural: `${name.toLowerCase()}s`, description }, references: [], dependencies: [] });
    content.writeItems([thing(borrower, "Borrower", "A person.")]);
    content.writeItems([thing(loan, "Loan", `What a [](item:${borrower}#lowercase-singular) owes.`)]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    // The preview provider stands outside every module, as a list of every module's threads puts it; the chip is read in its module.
    await act(async () => {
      root.render(React.createElement(ItemPreviewProvider, null, React.createElement(InModule, { store: content, scopeId } as Parameters<typeof InModule>[0], React.createElement(ItemChip, { itemId: loan }))));
    });
    await act(async () => {
      hover(container.querySelector(".MuiChip-root") ?? assert.fail("No chip showed."));
      await rest();
    });
    const preview = document.querySelector("[role=tooltip]") ?? assert.fail("No preview showed.");
    assert.match(preview.textContent ?? "", /What a borrower owes\./);
    // The mention in the preview previews its own item, in a preview of its own.
    await act(async () => {
      hover(preview.querySelector("a, [role=link], .MuiLink-root") ?? assert.fail("No mention in the preview."));
      await rest();
    });
    assert.ok([...document.querySelectorAll("[role=tooltip]")].some((shown) => /A person\./.test(shown.textContent ?? "")));
    await act(async () => root.unmount());
  });
});
