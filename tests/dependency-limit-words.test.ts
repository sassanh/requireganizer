import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { STAGE_REGISTER_KIND, Workflow } from "../modules/workflow";
import { WORKFLOW } from "../shared/store";

describe("dependency limit words", () => {
  it("names a scope another scope lets its items depend on in generic words when the workflow gives none", () => {
    const workflow = new Workflow({ ...WORKFLOW.definition, scopeItMayDependOnWords: undefined });
    const limit = workflow.dependencyLimit(stageOf(workflow));
    assert.match(limit, /a scope its own scope lets it depend on/);
    assert.doesNotMatch(limit, /module/);
  });

  it("names it in Modules' words in the project's workflow", () => {
    const limit = WORKFLOW.dependencyLimit(stageOf(WORKFLOW));
    assert.match(limit, /a module its own module depends on/);
    assert.doesNotMatch(limit, /a scope its own scope lets it depend on/);
  });
});

function stageOf(workflow: Workflow): string {
  const stage = workflow.definition.registers.find(({ registerKind }) => registerKind === STAGE_REGISTER_KIND);
  assert.ok(stage != null, "the workflow has a stage");
  return stage.id;
}
