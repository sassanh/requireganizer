import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { CascadesDesk } from "../modules/cascades/desk";
import type { CascadesPageValue } from "../modules/cascades/ui/context";
import { EMPTY_CASCADES_VIEW, registerKey } from "../modules/cascades/view";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import { coverageUnitId } from "../modules/workflow";
import type { Store } from "../shared/store";
import { newId } from "../shared/utilities";
import { registerDomGlobals } from "./support/domGlobals";

function signAll(content: Store, register: string): void {
  for (let round = 0; round < 5; round += 1) {
    for (const unit of content.registerUnits(register)) {
      if (content.signable(unit.unitId)) content.sign(unit.unitId, content.signingCovers(unit.unitId)!);
    }
  }
}

/**
 * A module with signed feature B and a signed user story D referencing it,
 * Requirements' coverage of D signed, and a thread on Requirements whose cascade changes what the test makes it
 * change; with the page's reading of Cascades as the view the host would
 * send of what the cascades hold now.
 */
function cascadeOnD() {
  const holder: { project: ProjectStore | null } = { project: null };
  const desk = new CascadesDesk(() => holder.project, () => {});
  const project = createProjectStore(blankProjectState(), [LEGACY_MODULE_ID], { threadRules: desk.cascadesOf });
  holder.project = project;
  const content = project.allScopes.find((scope) => scope.workflow.isRegister("needs"))!;
  content.writeItems([{ type: "add", id: newId(), register: "module-overview", kind: "purpose", content: { text: "Owners get a trusted spec." }, references: [], dependencies: [] }]);
  signAll(content, "module-overview");
  const a = newId();
  content.writeItems([{ type: "add", id: a, register: "capabilities", kind: "capability", content: { name: "Staging", description: "Staged workflow." }, references: [], dependencies: [] }]);
  signAll(content, "capabilities");
  const [b, user, d] = [newId(), newId(), newId()];
  content.writeItems([
    { type: "add", id: b, register: "features-and-target-users", kind: "feature", content: { name: "Order", description: "Stages in order.", capability: [a] }, references: [], dependencies: [] },
    { type: "add", id: user, register: "features-and-target-users", kind: "target-user", content: { name: "spec owner", description: "Decides." }, references: [], dependencies: [] },
  ]);
  signAll(content, "features-and-target-users");
  content.writeItems([{ type: "add", id: d, register: "needs", kind: "user-story", content: { targetUsers: [user], outcome: "to sign stages in order", reason: "work rests on settled work" }, references: [b], dependencies: [] }]);
  signAll(content, "needs");
  signAll(content, "requirements");
  const scopeId = project.idOf(content);
  const place = { scopeId, threadId: content.openRegisterThread("requirements", "Rename Order.") };
  /** Another thread, whose cascade is not the one read here. */
  const other = { scopeId, threadId: content.openRegisterThread("requirements", "Add Undo.") };
  /** Change an item for a thread's cascade, the first thread's by default, leaving the change unsigned. */
  const change = (itemId: string, kind: string, field: string, value: string, at = place) => {
    const before = content.versionOf(itemId)!;
    content.writeItems([{ type: "change", item: itemId, content: { ...content.storedIndex.get(itemId)!.item.content, [field]: value } }]);
    desk.noteWork(at, { kind: "spec owner" }, null, [{ itemId, kind, before, after: content.versionOf(itemId)! }]);
  };
  /** Add a feature for a thread's cascade, the first thread's by default, leaving it unsigned. */
  const addFeature = (name: string, at = place) => {
    const id = newId();
    content.writeItems([{ type: "add", id, register: "features-and-target-users", kind: "feature", content: { name, description: `${name} stages.`, capability: [a] }, references: [], dependencies: [] }]);
    desk.noteWork(at, { kind: "spec owner" }, null, [{ itemId: id, kind: "feature", before: null, after: content.versionOf(id)! }]);
    return id;
  };
  const cascades = (): CascadesPageValue => {
    const holds: CascadesPageValue["view"]["holds"] = {};
    for (const hold of desk.live().holds()) for (const unitId of hold.units.keys()) holds[unitId] = { ...hold.cascade.place, label: "A thread" };
    // The thread's cascade as the host sends it, with the items it changed now; the rest of it is not read here.
    const cascade = { scopeId, threadId: place.threadId, register: "requirements", changed: desk.changedOf(place).map(({ itemId }) => itemId), parked: null } as unknown as CascadesPageValue["view"]["cascades"][number];
    return { client: null as never, view: { ...EMPTY_CASCADES_VIEW, cascades: [cascade], holds }, scopes: [{ id: scopeId, name: null }], scopeStore: (id) => (id === scopeId ? content : null), askToUnpark: null, sendInThread: null };
  };
  return { content, a, b, d, place, other, change, addFeature, cascades, needs: registerKey(scopeId, "needs"), features: registerKey(scopeId, "features-and-target-users"), requirements: registerKey(scopeId, "requirements") };
}

async function turnsModule() {
  return await import("../modules/cascades/ui/turns");
}

describe("the front of a thread's cascade", () => {
  before(registerDomGlobals);

  const stagesOf = (stages: readonly { register: string }[]) => stages.map(({ register }) => register);

  it("is only the upstream stage while the change there is not signed, and the downstream stage whose items it put out of date once it is", async () => {
    const { frontStages, ownerTurns } = await turnsModule();
    const { content, b, d, place, change, cascades, features, needs } = cascadeOnD();
    // B drafted: D, and Needs' coverage of and impact on B, rest on B, not yet signed; only Features is the front.
    change(b, "feature", "name", "Ordering");
    assert.deepEqual(stagesOf(frontStages(cascades(), place)), ["features-and-target-users"]);
    assert.deepEqual([...ownerTurns(cascades()).front], [features]);
    assert.ok(ownerTurns(cascades()).threads.has(place.threadId));

    // B signed: D is out of date, to be written again or signed as it is; Needs is the front, and its line goes through D.
    signAll(content, "features-and-target-users");
    assert.deepEqual(stagesOf(frontStages(cascades(), place)), ["needs"]);
    assert.deepEqual([...ownerTurns(cascades()).front], [needs]);
    assert.equal(cascades().view.holds[d]?.threadId, place.threadId);
    assert.ok(content.signable(d));
    // Needs' coverage of B, unsigned since B changed, is the spec owner's to sign, so the chip says Sign.
    assert.ok(ownerTurns(cascades()).threads.has(place.threadId));

    // Needs and Requirements signed: the cascade has no front.
    signAll(content, "needs");
    signAll(content, "requirements");
    assert.deepEqual(frontStages(cascades(), place), []);
    assert.equal(ownerTurns(cascades()).front.size, 0);
  });

  it("is the downstream stage where a new item signed upstream has nothing covering it yet, until that coverage is signed", async () => {
    const { frontStages } = await turnsModule();
    const { content, place, addFeature, cascades } = cascadeOnD();
    const f = addFeature("Undo");
    assert.deepEqual(stagesOf(frontStages(cascades(), place)), ["features-and-target-users"]);
    signAll(content, "features-and-target-users");
    // Needs' coverage of F, which no user story references, stays in the cascade's Hold, signable now: the line goes through it.
    const covered = coverageUnitId("needs", f);
    assert.equal(content.unitState(covered)?.signatureCounts, false);
    assert.equal(cascades().view.holds[covered]?.threadId, place.threadId);
    assert.ok(content.signable(covered));
    assert.deepEqual(stagesOf(frontStages(cascades(), place)), ["needs"]);

    // The coverage signed: the front moves on from Needs.
    content.sign(covered, content.signingCovers(covered)!);
    assert.ok(!stagesOf(frontStages(cascades(), place)).includes("needs"));
  });

  it("stays at the downstream stage while another thread's work keeps that stage closed", async () => {
    const { frontStages } = await turnsModule();
    const { content, place, other, addFeature, cascades } = cascadeOnD();
    const f = addFeature("Undo");
    signAll(content, "features-and-target-users");
    // Another thread drafts a feature: Features is not complete, so Needs is closed to signing by the stage rule.
    addFeature("Trace", other);
    assert.notEqual(content.stageClosed("needs", "signing"), null);
    // Needs' coverage of F is in the cascade's Hold, which lets it be signed now, so Needs is the front, and going through finds it.
    assert.deepEqual(stagesOf(frontStages(cascades(), place)), ["needs"]);
    assert.ok(content.signable(coverageUnitId("needs", f)));
  });
});

describe("an open thread's title row", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("says in one chip what waits on the spec owner, explained in its tooltip, and none while nothing does", async () => {
    const { waitsOnYouLabel, waitsOnYouLines } = await import("../modules/workflow/ui/ThreadView");
    assert.equal(waitsOnYouLabel(true, false), "Answer");
    assert.equal(waitsOnYouLabel(false, true), "Sign");
    assert.equal(waitsOnYouLabel(true, true), "Answer · Sign");
    assert.equal(waitsOnYouLabel(false, false), null);
    // Its tooltip explains each word shown, and only those.
    assert.deepEqual(waitsOnYouLines("the thread waits for your reply.", true), ["Answer: the thread waits for your reply.", "Sign: the thread has changes waiting for your signature."]);
    assert.deepEqual(waitsOnYouLines(null, true), ["Sign: the thread has changes waiting for your signature."]);
    assert.deepEqual(waitsOnYouLines("the thread waits for your reply.", false), ["Answer: the thread waits for your reply."]);
  });

  it("keeps its title on one line, and shows the thread's details over its messages only once expanded, and not on a click of its buttons", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { workflowViewContext } = await import("../modules/workflow/ui/context");
    const { workflowSlotsContext } = await import("../modules/workflow/ui/slots");
    const { default: ThreadView } = await import("../modules/workflow/ui/ThreadView");
    const thread = { id: "t1", unitId: "u1", register: "needs", removedUnit: null, resolution: null, messages: [{ id: "m1", author: { kind: "agent", agentId: "a1" }, text: "Which name?", at: null }] };
    const shownModule = {
      unitState: (id: string) => (id === "u1" ? { kind: "item" } : null),
      threadsOf: () => [thread],
      threadsOfRegister: () => [thread],
      unitShownLabel: () => "US-01",
      threadClosed: () => null,
    };
    let rendered = 0;
    const slots = {
      thread: () => {
        rendered += 1;
        return React.createElement("span", { "data-testid": "details" }, "Workers");
      },
      threadSigns: () => true,
      threadActions: () => React.createElement("button", { type: "button", "data-testid": "action" }, "Act"),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    await act(async () => {
      root.render(
        React.createElement(
          workflowViewContext.Provider,
          { value: { module: shownModule, workflow: { register: () => ({ label: "Needs" }) }, preview: null } as never },
          React.createElement(
            workflowSlotsContext.Provider,
            { value: slots as never },
            React.createElement(ThreadView, {
              register: "needs",
              place: "u1",
              form: "docked",
              anchor: null,
              editable: false,
              autoFocus: false,
              focusMessage: null,
              onMessageFocused: () => {},
              onShow: () => {},
              onClose: () => {},
            }),
          ),
        ),
      );
    });
    const row = container.querySelector("[aria-expanded]")!;
    // The thread waits for the spec owner's answer, its last message being an agent's, and holds drafts to sign.
    assert.equal(container.querySelector(".MuiChip-root")?.textContent, "Answer · Sign");
    assert.equal(row.getAttribute("aria-expanded"), "false");
    assert.equal(container.querySelector("[data-testid=details]"), null);
    assert.equal(rendered, 0);

    // A click on one of the row's buttons acts by itself.
    await act(async () => container.querySelector("[data-testid=action]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.equal(row.getAttribute("aria-expanded"), "false");

    // A click on the chip, which is not a button, expands the row like the rest of it.
    await act(async () => container.querySelector(".MuiChip-root")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.equal(row.getAttribute("aria-expanded"), "true");
    assert.notEqual(container.querySelector("[data-testid=details]"), null);

    // The row stays one line while expanded, the details showing the title whole.
    assert.equal(container.querySelectorAll(".MuiTypography-noWrap").length, 1);

    // Hovered, the title shows whole in a tooltip only while it is cut short.
    const title = container.querySelector(".MuiTypography-noWrap")!;
    const hover = async () => {
      await act(async () => {
        title.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      const shown = document.querySelector("[role=tooltip]")?.textContent ?? null;
      await act(async () => {
        title.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      return shown;
    };
    assert.equal(await hover(), null);
    Object.defineProperty(title, "scrollWidth", { configurable: true, value: 400 });
    Object.defineProperty(title, "clientWidth", { configurable: true, value: 120 });
    assert.equal(await hover(), "Thread on US-01");

    // A click on the row collapses it again: the details slide back up, then go.
    await act(async () => row.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.equal(row.getAttribute("aria-expanded"), "false");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    assert.equal(container.querySelector("[data-testid=details]"), null);
    await act(async () => root.unmount());
  });
});
