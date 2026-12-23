import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { type MadeChange, threadKey } from "../modules/cascades";
import { ProjectCascades } from "../modules/cascades/holds";
import type { CascadesRecord } from "../modules/cascades/record";
import { blankProjectState, createProjectStore } from "../modules/modules";
import { joinedUnitText, UnitText, unitText, UserFacingError } from "../shared/lib/errors";
import { newId } from "../shared/utilities";
import { registerDomGlobals } from "./support/domGlobals";

const AT = "2026-12-17T00:00:00.000Z";

/** A Lending module whose feature B rests on capability A, which a thread's cascade changed and is not signed yet; B is held with it. */
function heldFeature() {
  const project = createProjectStore(blankProjectState(), []);
  project.enableModules("Lending");
  const content = project.listedModules[0]!.content;
  const signAll = (register: string) => {
    for (let round = 0; round < 5; round += 1) {
      for (const unit of content.registerUnits(register)) if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  };
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll("module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll("capabilities");
  const b = newId();
  content.writeItems([{ type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] }]);
  signAll("features-and-target-users");
  const thread = content.openRegisterThread("features-and-target-users", "Rename the capability.");
  const scopeId = project.idOf(content);
  const before = content.versionOf(a)!;
  content.writeItems([{ type: "change", item: a, content: { name: "Stages", description: "Staged workflow." } }]);
  const made: MadeChange = { itemId: a, kind: "capability", before, after: content.versionOf(a)! };
  const record: CascadesRecord = { [threadKey({ scopeId, threadId: thread })]: { writes: [{ by: { kind: "spec owner" }, at: AT, messageId: null, changes: [made] }], notes: [], reviewAnswers: [], parkRequests: [], doneMarks: [] } };
  const cascades = new ProjectCascades(project, () => record);
  return { project, content, a, b, scopeId, cascades };
}

describe("texts naming units", () => {
  it("read as plain text, each unit by its label, and keep each unit apart for the page", () => {
    const a = { scopeId: "m", unitId: "a", label: "REQ-01" };
    const b = { scopeId: "m", unitId: "coverage:s:b", label: "coverage of REQ-02" };
    const text = unitText`Not signed: ${joinedUnitText([a, b], ", ")} and ${2} more.`;
    assert.equal(String(text), "Not signed: REQ-01, coverage of REQ-02 and 2 more.");
    assert.deepEqual(text.parts, ["Not signed: ", a, ", ", b, " and 2 more."]);
    const error = new UserFacingError(text);
    assert.equal(error.message, String(text));
    assert.equal(error.text, text);
    assert.equal(new UserFacingError("Plain.").text, null);
    assert.equal(String(new UnitText([])), "");
  });

  it("name the units a held unit waits on, as its module and the page each read them", () => {
    const { content, a, b, scopeId, cascades } = heldFeature();
    const why = cascades.closedToSigning(b);
    assert.ok(why instanceof UnitText);
    assert.equal(String(why), `${content.unitLabel(b)} can be signed once what it rests on is signed: ${content.linkName(a)}.`);
    assert.deepEqual(
      why.parts.filter((part) => typeof part !== "string"),
      [
        { scopeId, unitId: b, label: content.unitLabel(b) },
        { scopeId, unitId: a, label: content.linkName(a) },
      ],
    );
  });

  describe("in a notice", () => {
    before(registerDomGlobals);
    after(() => document.body.replaceChildren());

    it("show each unit the project holds as its chip, and one it no longer holds by its label", async () => {
      const React = await import("react");
      const { act } = await import("react");
      const { createThemedRoot } = await import("./support/themedRoot");
      const { projectContext } = await import("../shared/projectContext");
      const { default: NoticeText } = await import("../shared/components/NoticeText");
      const { project, content, b, scopeId } = heldFeature();
      const gone = { scopeId, unitId: newId(), label: "REQ-99" };
      const text = unitText`Held: ${content.namedUnit(b)} and ${gone}.`;
      const value = { status: "ready", shownId: scopeId, moduleStore: (id: string) => (id === scopeId ? project.scopeWithId(id) : null) };
      const container = document.createElement("div");
      document.body.append(container);
      const root = await createThemedRoot(container);
      await act(async () => {
        root.render(React.createElement(projectContext.Provider, { value: value as never }, React.createElement(NoticeText, { text })));
      });
      const chips = [...container.querySelectorAll(".MuiChip-root")];
      assert.equal(chips.length, 1);
      assert.match(chips[0]!.textContent ?? "", new RegExp(content.itemNameOf(b)!));
      assert.match(container.textContent ?? "", /^Held: .+ and REQ-99\.$/);
      await act(async () => root.unmount());
    });

    it("show an item a parked thread added as a chip that previews its text and opens the thread", async () => {
      const React = await import("react");
      const { act } = await import("react");
      const { createThemedRoot } = await import("./support/themedRoot");
      const { projectContext } = await import("../shared/projectContext");
      const { subscribePlaceRequests } = await import("../shared/lib/placeRequests");
      const { parkedAnnotation } = await import("../modules/cascades/cascade");
      const { default: NoticeText } = await import("../shared/components/NoticeText");
      const project = createProjectStore(blankProjectState(), []);
      project.enableModules("Lending");
      const content = project.listedModules[0]!.content;
      const scopeId = project.idOf(content);
      const thread = content.openRegisterThread("domain-model", "Write the domain.");
      // The thread added Loan, and parking it took Loan out of the project.
      const loan = newId();
      const after = { scope: null, content: { name: "Loan", lowercaseName: "loan", plural: "Loans", lowercasePlural: "loans", description: "Money lent." }, references: [], dependencies: [], removed: false };
      const { key, value: annotation } = parkedAnnotation([{ itemId: loan, kind: "thing", before: null, after }]);
      content.annotateThread(thread, key, annotation);
      const value = { status: "ready", shownId: scopeId, moduleStore: (id: string) => (id === scopeId ? project.scopeWithId(id) : null) };
      const container = document.createElement("div");
      document.body.append(container);
      const root = await createThemedRoot(container);
      await act(async () => {
        root.render(React.createElement(projectContext.Provider, { value: value as never }, React.createElement(NoticeText, { text: unitText`${{ scopeId, unitId: loan, label: "THG-01" }}: Kind of names a removed item.` })));
      });
      const chip = container.querySelector(".MuiChip-root") ?? assert.fail("No chip showed.");
      assert.equal(chip.textContent, "THG-01");
      await act(async () => {
        chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      assert.match((document.querySelector("[role=tooltip]") ?? assert.fail("No preview showed.")).textContent ?? "", /Money lent\./);
      const requests: { place: { register: string }; message: { threadId: string } | null }[] = [];
      const stop = subscribePlaceRequests((request) => requests.push(request as never));
      await act(async () => (chip as HTMLElement).click());
      stop();
      assert.deepEqual(requests.map(({ place, message }) => [place.register, message?.threadId]), [["domain-model", thread]]);
      await act(async () => root.unmount());
    });

    it("preview the item a chip names, with the chips and mentions its text holds", async () => {
      const React = await import("react");
      const { act } = await import("react");
      const { createThemedRoot } = await import("./support/themedRoot");
      const { projectContext } = await import("../shared/projectContext");
      const { default: NoticeText } = await import("../shared/components/NoticeText");
      const project = createProjectStore(blankProjectState(), []);
      project.enableModules("Lending");
      const content = project.listedModules[0]!.content;
      const scopeId = project.idOf(content);
      const borrower = newId();
      const loan = newId();
      const thing = (id: string, name: string, description: string) => ({ type: "add" as const, id, register: "domain-model", kind: "thing", content: { name, lowercaseName: name.toLowerCase(), plural: `${name}s`, lowercasePlural: `${name.toLowerCase()}s`, description }, references: [], dependencies: [] });
      content.writeItems([thing(borrower, "Borrower", "A person.")]);
      content.writeItems([thing(loan, "Loan", `What a [](item:${borrower}#lowercase-singular) owes.`)]);
      const value = { status: "ready", shownId: scopeId, moduleStore: (id: string) => (id === scopeId ? project.scopeWithId(id) : null) };
      const container = document.createElement("div");
      document.body.append(container);
      const root = await createThemedRoot(container);
      await act(async () => {
        root.render(React.createElement(projectContext.Provider, { value: value as never }, React.createElement(NoticeText, { text: unitText`Held: ${content.namedUnit(loan)}.` })));
      });
      const chip = container.querySelector(".MuiChip-root") ?? assert.fail("No chip showed.");
      await act(async () => {
        chip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      const preview = document.querySelector("[role=tooltip]") ?? assert.fail("No preview showed.");
      assert.match(preview.textContent ?? "", /What a borrower owes\./);
      await act(async () => root.unmount());
    });
  });
});
