import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EMPTY_HISTORY, KEPT_STEPS, type ProjectHistory, pruned, withStep } from "../modules/history/history";

const address = (n: number): string => n.toString(16).padStart(64, "0");

function stepped(history: ProjectHistory, n: number): ProjectHistory {
  return pruned(withStep(history, {
    id: `step-${n}`,
    sequence: n,
    before: address(n),
    after: address(n + 1),
    at: new Date(n * 1000).toISOString(),
    kind: "edit",
    description: null,
    by: { kind: "spec owner", movedFocusTo: null },
    focus: null,
    change: null,
  }));
}

describe("history pruning", () => {
  it("keeps every step whose links stay as the same object", () => {
    let history = EMPTY_HISTORY;
    for (let n = 0; n < KEPT_STEPS + 5; n += 1) history = stepped(history, n);
    const before = history;
    const after = stepped(before, KEPT_STEPS + 5);

    assert.equal(after.steps.length, KEPT_STEPS);
    // The oldest kept step loses its parent, which gave way.
    assert.equal(after.steps[0]!.parent, null);
    assert.notEqual(after.steps[0], before.steps[1]);
    // Every other step carried over is the same object, so it is not written again.
    for (let index = 1; index < KEPT_STEPS - 1; index += 1) {
      assert.equal(after.steps[index], before.steps[index + 1]);
    }
  });
});
