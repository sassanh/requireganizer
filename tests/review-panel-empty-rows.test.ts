import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ReviewPartView, ThreadReviewView } from "../modules/delegation/host";
import type { DelegationPageValue } from "../modules/delegation/ui/context";
import { delegationContext } from "../modules/delegation/ui/context";
import type { ReviewOf } from "../modules/delegation/ui/ReviewRequest";
import { CoverChoice } from "../modules/delegation/ui/ReviewRequest";
import { blankProjectState, createProjectStore } from "../modules/modules";
import type { Store } from "../shared/store";

/** The module "Lending", whose page the panel shows. */
function lending(): Store {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  return project.listedModules[0]!.content as Store;
}

const part = (register: string, units: number, changed: number): ReviewPartView => ({ scopeId: "lending", register, units, changed, givers: [], takers: [] });

/** Each row of what to review, by its label's start, with whether its checkbox shows checked and whether it is disabled. */
function rows(parts: ReviewPartView[], of: ReviewOf): Record<string, { checked: boolean; disabled: boolean }> {
  const store = lending();
  const review: ThreadReviewView = { answered: true, held: true, parts, changers: [] };
  const value = { scopes: [{ id: "lending", name: "Lending" }], scopeStore: () => store, shownScopeId: "lending" } as unknown as DelegationPageValue;
  const markup = renderToStaticMarkup(
    createElement(
      delegationContext.Provider,
      { value },
      createElement(CoverChoice, { review, of, chosenScope: "lending", chosenRegisters: parts.map(({ register }) => register), onScope: () => {}, onRegisters: () => {} }),
    ),
  );
  const found: Record<string, { checked: boolean; disabled: boolean }> = {};
  for (const [, label] of markup.matchAll(/<label[^>]*>([\s\S]*?)<\/label>/g)) {
    const input = /<input[^>]*type="checkbox"[^>]*>/.exec(label!)?.[0] ?? "";
    const text = label!.replace(/<style[^>]*>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "");
    found[text.replace(/ \(.*$/, "")] = { checked: /\schecked=""/.test(input), disabled: /\sdisabled=""/.test(input) };
  }
  return found;
}

describe("the Review panel's parts to review", () => {
  it("shows a part with no unit changed since it was last reviewed unchecked, when it is the only part", () => {
    const shown = rows([part("requirements", 5, 0)], "what changed");
    assert.deepEqual(shown["Current stage: Requirements"], { checked: false, disabled: true });
  });

  it("shows a part with no unit changed unchecked beside one with changes, which is then the only choice", () => {
    const shown = rows([part("domain-model", 2, 2), part("requirements", 5, 0)], "what changed");
    assert.deepEqual(shown["Current stage: Requirements"], { checked: false, disabled: true });
    assert.deepEqual(shown["Domain model"], { checked: true, disabled: true });
  });

  it("keeps a part with changes checked as before, and every part a review of everything carries", () => {
    assert.deepEqual(rows([part("requirements", 5, 3)], "what changed")["Current stage: Requirements"], { checked: true, disabled: true });
    const everything = rows([part("domain-model", 2, 0), part("requirements", 5, 0)], "everything");
    assert.deepEqual(everything["Domain model"], { checked: true, disabled: false });
    assert.deepEqual(everything["Current stage: Requirements"], { checked: true, disabled: false });
  });
});
