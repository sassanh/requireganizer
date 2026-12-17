import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";

/**
 * A thread on the register "domain-model", as `ThreadOwner` shows it with
 * `onOpenHere` or without; clicking its chip, what went to the thread's
 * place and what opened it where the chip is.
 */
async function clickOwner(opensHere: boolean): Promise<{ went: string[]; openedHere: number }> {
  const React = await import("react");
  const { act } = await import("react");
  const { createThemedRoot } = await import("./support/themedRoot");
  const { unitOpenerContext, workflowViewContext } = await import("../modules/workflow/ui/context");
  const { default: ThreadOwner } = await import("../modules/workflow/ui/ThreadOwner");
  const went: string[] = [];
  let openedHere = 0;
  const shownModule = { unitState: () => null, removedItemText: () => null };
  const workflow = { isRegister: () => true, register: () => ({ label: "Domain model" }) };
  const thread = { id: "t1", unitId: null, register: "domain-model", removedUnit: null, messages: [{}] };
  const container = document.createElement("div");
  document.body.append(container);
  const root = await createThemedRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        workflowViewContext.Provider,
        { value: { module: shownModule, workflow, preview: null } as never },
        React.createElement(
          unitOpenerContext.Provider,
          { value: (place: { register: string }) => went.push(place.register) },
          React.createElement(ThreadOwner, { thread: thread as never, moduleName: "Cascades", ...(opensHere ? { onOpenHere: () => (openedHere += 1) } : {}) }),
        ),
      ),
    );
  });
  const chip = container.querySelector(".MuiChip-root")!;
  assert.equal(chip.textContent, "Cascades · Domain model");
  await act(async () => {
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => root.unmount());
  return { went, openedHere };
}

describe("what a thread is on, as a chip", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("goes to where the thread is", async () => {
    assert.deepEqual(await clickOwner(false), { went: ["domain-model"], openedHere: 0 });
  });

  it("opens the thread right there with onOpenHere, going nowhere", async () => {
    assert.deepEqual(await clickOwner(true), { went: [], openedHere: 1 });
  });
});
