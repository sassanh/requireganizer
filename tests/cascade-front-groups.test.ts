import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { CascadesDesk } from "../modules/cascades/desk";
import type { CascadesPageValue } from "../modules/cascades/ui/context";
import { EMPTY_CASCADES_VIEW } from "../modules/cascades/view";
import { blankProjectState, createProjectStore, LEGACY_MODULE_ID, type ProjectStore } from "../modules/modules";
import { coverageUnitId, mentionMarkup } from "../modules/workflow";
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
 * A module signed up to Requirements, with requirement R on user story D,
 * and a thread on Requirements whose cascade changed feature B, which D
 * references, and added feature F, both signed: D is out of date and
 * nothing in Needs covers F yet. The page reads Cascades as the view the
 * host would send, with `marked` passed to the spec owner's client.
 */
function frontAtNeeds() {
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
  const before = content.versionOf(b)!;
  content.writeItems([{ type: "change", item: b, content: { ...content.storedIndex.get(b)!.item.content, name: "Ordering" } }]);
  const f = newId();
  content.writeItems([{ type: "add", id: f, register: "features-and-target-users", kind: "feature", content: { name: "Undo", description: "Undo stages.", capability: [a] }, references: [], dependencies: [] }]);
  desk.noteWork(place, { kind: "spec owner" }, null, [
    { itemId: b, kind: "feature", before, after: content.versionOf(b)! },
    { itemId: f, kind: "feature", before: null, after: content.versionOf(f)! },
  ]);
  signAll(content, "features-and-target-users");
  const marked: unknown[][] = [];
  const reviewed: unknown[][] = [];
  const cascades = (): CascadesPageValue => {
    const holds: CascadesPageValue["view"]["holds"] = {};
    for (const hold of desk.live().holds()) for (const unitId of hold.units.keys()) holds[unitId] = { ...hold.cascade.place, label: "A thread" };
    const cascade = { scopeId, threadId: place.threadId, register: "requirements", changed: [], parked: null, front: desk.frontWork(place) } as unknown as CascadesPageValue["view"]["cascades"][number];
    return {
      client: { markRegisterDone: async (...args: unknown[]) => void marked.push(args) } as never,
      view: { ...EMPTY_CASCADES_VIEW, cascades: [cascade], holds },
      scopes: [{ id: scopeId, name: null }],
      scopeStore: (id) => (id === scopeId ? content : null),
      askToUnpark: null,
      sendInThread: null,
      askToReview: { can: () => true, open: (...args) => void reviewed.push(args) },
    };
  };
  return { desk, content, scopeId, place, b, d, f, cascades, marked, reviewed };
}

describe("the request to write a register at the cascade's front", () => {
  before(registerDomGlobals);

  it("names each register, its items out of date and those nothing covers yet, and asks to mark it done", async () => {
    const { writeRequest } = await import("../modules/cascades/ui/front");
    const { content, desk, place, b, d, f, cascades } = frontAtNeeds();
    const [line] = desk.frontWork(place);
    assert.equal(line?.register, "needs");
    assert.equal(line?.state, "to write");
    assert.ok(line!.units.includes(coverageUnitId("needs", f)));
    assert.equal(
      writeRequest(cascades(), place, [line!]),
      [
        "Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there:",
        `- Needs: out of date: ${mentionMarkup(content.codeOf(d)!, d)}; not covered yet: ${mentionMarkup(content.codeOf(f)!, f)}`,
      ].join("\n"),
    );
    // An item with a finding or a choice open on it in the thread is named too, on its own register's line only.
    const page = cascades();
    page.view.cascades[0]!.notes = [
      { body: { kind: "finding", unitId: d, itemId: d, rule: "rule", how: "how" } },
      { body: { kind: "choice", unitId: d, itemId: d, choice: "choice" } },
      { body: { kind: "finding", unitId: b, itemId: b, rule: "rule", how: "how" } },
    ] as never;
    const named = mentionMarkup(content.codeOf(d)!, d);
    const row = writeRequest(page, place, [line!]).split("\n")[1]!;
    assert.ok(row.endsWith(`; open findings on: ${named}; open choices on: ${named}`));
  });
});

describe("the cascade's front in a thread's details", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("groups its lines by where the work stands, each offering its own asks, and marks a register done or not", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { cascadesContext } = await import("../modules/cascades/ui/context");
    const { CascadeFront } = await import("../modules/cascades/ui/CascadesWorkflowSlots");
    const { provideThreadWriter } = await import("../modules/workflow/ui/threadWriting");
    const { writeRequest } = await import("../modules/cascades/ui/front");
    const { desk, scopeId, place, cascades, marked, reviewed } = frontAtNeeds();
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    const render = async () =>
      act(async () => root.render(React.createElement(cascadesContext.Provider, { value: cascades() }, React.createElement(CascadeFront, { threadId: place.threadId, locked: false, goneThrough: false }))));
    const button = (name: string) => [...container.querySelectorAll("button")].find((each) => each.textContent === name) ?? null;
    const groups = () => [...container.querySelectorAll("[role=group]")].map((group) => group.getAttribute("aria-label"));
    const click = async (name: string) => act(async () => button(name)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    // No message box takes text: the asks to write are off.
    await render();
    assert.deepEqual(groups(), ["To write"]);
    assert.equal(button("Write")?.disabled, true);
    assert.equal(button("Write all")?.disabled, true);

    // With the thread's message box shown, Write puts the request in it; Write all asks for every register to write.
    const written: string[] = [];
    const stop = provideThreadWriter(place.threadId, (text) => written.push(text));
    await render();
    await click("Write");
    await click("Write all");
    const line = desk.frontWork(place)[0]!;
    assert.deepEqual(written, [writeRequest(cascades(), place, [line]), writeRequest(cascades(), place, [line])]);
    stop();

    // Marked done, Needs is to review: its Review opens the thread's own Review panel on it, and Not done clears the mark.
    await click("Mark as done");
    assert.deepEqual(marked, [[scopeId, place.threadId, { scopeId, register: "needs" }, true]]);
    desk.markDone(place, { scopeId, register: "needs" }, true);
    await render();
    assert.deepEqual(groups(), ["To review"]);
    assert.equal(button("Write"), null);
    await click("Review");
    assert.deepEqual(reviewed, [[place, { scopeId, register: "needs" }]]);
    await click("Not done");
    assert.deepEqual(marked.at(-1), [scopeId, place.threadId, { scopeId, register: "needs" }, false]);

    // While another cascade is gone through, marking is off.
    await act(async () => root.render(React.createElement(cascadesContext.Provider, { value: cascades() }, React.createElement(CascadeFront, { threadId: place.threadId, locked: true, goneThrough: false }))));
    assert.equal(button("Not done")?.disabled, true);
    await act(async () => root.unmount());
  });
});

describe("text written into an open thread's message box", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("goes below what is typed, then opens the choice of whom to send it to", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { workflowViewContext } = await import("../modules/workflow/ui/context");
    const { workflowSlotsContext } = await import("../modules/workflow/ui/slots");
    const { default: ThreadPanel } = await import("../modules/workflow/ui/ThreadPanel");
    const { canWriteInThread, writeInThread } = await import("../modules/workflow/ui/threadWriting");
    const thread = { id: "t2", unitId: null, register: "needs", removedUnit: null, resolution: null, messages: [{ id: "m1", author: { kind: "person" }, text: "Start.", at: null }] };
    const shownModule = { unitState: () => null, threadClosed: () => null, findLinked: () => null, mentionCandidates: () => [] };
    const sent: string[] = [];
    const slots = {
      send: {
        render: ({ disabled }: { disabled: boolean }) => React.createElement("button", { type: "button", "data-testid": "send", disabled }, "Send"),
        submit: async () => void sent.push("opened"),
      },
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    assert.equal(canWriteInThread("t2"), false);
    await act(async () => {
      root.render(
        React.createElement(
          workflowViewContext.Provider,
          { value: { module: shownModule, workflow: { register: () => ({ label: "Needs" }) }, preview: null } as never },
          React.createElement(workflowSlotsContext.Provider, { value: slots as never }, React.createElement(ThreadPanel, { register: "needs", unitId: null, threads: [thread as never], editable: true })),
        ),
      );
    });
    assert.equal(canWriteInThread("t2"), true);
    const send = () => container.querySelector<HTMLButtonElement>("[data-testid=send]")!;
    assert.equal(send().disabled, true);
    await act(async () => void writeInThread("t2", "Please update these."));
    assert.equal(send().disabled, false);
    assert.deepEqual(sent, ["opened"]);
    assert.match(container.textContent ?? "", /Please update these\./);
    await act(async () => void writeInThread("t2", "And these."));
    assert.match(container.textContent ?? "", /Please update these\.[\s\S]*And these\./);
    await act(async () => root.unmount());
    assert.equal(canWriteInThread("t2"), false);
  });
});
