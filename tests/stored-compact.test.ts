import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blankProjectState, createProjectStore, LEGACY_MODULE_ID } from "../modules/modules";
import { PieceStore, serializeProject } from "../modules/storage";

describe("stored pieces", () => {
  it("are compact, and give back the project they hold", () => {
    const project = createProjectStore(blankProjectState(), []);
    project.enableModules(LEGACY_MODULE_ID, "Lending");
    project.listedModules[0]!.content.openRegisterThread("module-overview", "Write the purpose.");
    const state = project.state;
    const pieces = new PieceStore();
    const root = pieces.addressOf(state);
    const reachable = [...pieces.reachable([root])];
    assert.ok(reachable.length > 3);
    for (const address of reachable) {
      const bytes = pieces.get(address)!.bytes!;
      assert.doesNotMatch(bytes, /\n|": |, /);
    }
    assert.equal(serializeProject(pieces.stateAt(root)), serializeProject(state));
  });
});
