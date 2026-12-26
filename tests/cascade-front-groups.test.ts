import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { CascadesDesk, FrontState, type RegisterWork } from "../modules/cascades/desk";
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
 * host would send.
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
  const reviewed: unknown[][] = [];
  const cascades = (): CascadesPageValue => {
    const holds: CascadesPageValue["view"]["holds"] = {};
    for (const hold of desk.live().holds()) for (const unitId of hold.units.keys()) holds[unitId] = { ...hold.cascade.place, label: "A thread" };
    const cascade = { scopeId, threadId: place.threadId, register: "requirements", changed: [], parked: null, ...desk.work(place) } as unknown as CascadesPageValue["view"]["cascades"][number];
    return {
      client: {} as never,
      view: { ...EMPTY_CASCADES_VIEW, cascades: [cascade], holds },
      scopes: [{ id: scopeId, name: null }],
      scopeStore: (id) => (id === scopeId ? content : null),
      askToUnpark: null,
      sendInThread: null,
      askToReview: { can: () => true, open: (...args) => void reviewed.push(args), count: () => 1 },
      autoAssign: null,
    };
  };
  return { desk, content, scopeId, place, b, d, f, cascades, reviewed };
}

describe("the request to update a register at the cascade's front", () => {
  before(registerDomGlobals);

  it("names each register, how many of its items are out of date and how many nothing covers yet, and asks to mark it done", async () => {
    const { updateRequest } = await import("../modules/cascades/updateRequest");
    const { desk, place, b, d, f, cascades } = frontAtNeeds();
    const [line] = desk.work(place).front;
    assert.equal(line?.register, "needs");
    assert.equal(line?.state, FrontState.NeedsUpdate);
    assert.ok(desk.front(place)[0]!.units.includes(coverageUnitId("needs", f)));
    assert.deepEqual(updateRequest(cascades(), [], [line!]), {
      decide: false,
      text: [
        "Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there:",
        "- Needs: 1 out of date, 1 not covered yet",
      ].join("\n"),
    });
    // A finding open there is counted too, until a "done" answers it.
    const page = cascades();
    page.view.cascades[0]!.notes = [
      { id: "finding", body: { kind: "finding", unitId: d, itemId: d, rule: "rule", how: "how" } },
      { id: "choice", body: { kind: "choice", unitId: d, itemId: d, choice: "choice" } },
      { id: "elsewhere", body: { kind: "finding", unitId: b, itemId: b, rule: "rule", how: "how" } },
      { id: "answered", body: { kind: "finding", unitId: f, itemId: f, rule: "rule", how: "how" } },
    ] as never;
    const noted: RegisterWork = { ...line!, notes: [
      { id: "finding", agentId: "a", answered: false },
      { id: "choice", agentId: "a", answered: false },
      { id: "answered", agentId: "a", answered: true },
    ] };
    // A choice open there is named in its own words, with a line for the spec owner's choice, which the request waits on.
    const { text, decide } = updateRequest(page, page.view.cascades[0]!.notes, [noted]);
    assert.equal(decide, true);
    const [ask, row, ...choice] = text.split("\n");
    assert.match(ask!, /there\. Follow my choice under each choice:$/);
    assert.equal(row, "- Needs: 1 out of date, 1 not covered yet, 1 open finding");
    assert.deepEqual(choice, [`  Choice on ${mentionMarkup("", d)}: choice`, "  My choice: (you choose, and tell me why)"]);
  });
});

describe("the cascade's front in a thread's details", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  it("groups its lines by whose turn it is, each offering its own ask", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { cascadesContext } = await import("../modules/cascades/ui/context");
    const { CascadeFront } = await import("../modules/cascades/ui/CascadesWorkflowSlots");
    const { provideThreadWriter } = await import("../modules/workflow/ui/threadWriting");
    const { updateRequest } = await import("../modules/cascades/updateRequest");
    const { desk, content, scopeId, place, d, cascades, reviewed } = frontAtNeeds();
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    const render = async () =>
      act(async () => root.render(React.createElement(cascadesContext.Provider, { value: cascades() }, React.createElement(CascadeFront, { threadId: place.threadId, locked: false, goneThrough: false, collapse: () => {} }))));
    const button = (name: string) => [...container.querySelectorAll("button")].find((each) => each.textContent === name) ?? null;
    const groups = () => [...container.querySelectorAll("[role=group]")].map((group) => group.getAttribute("aria-label"));
    const click = async (name: string) => act(async () => button(name)!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    // No message box takes text: the asks to update are off.
    await render();
    assert.deepEqual(groups(), ["Needs update"]);
    assert.equal(button("Update")?.disabled, true);
    assert.equal(button("Update all")?.disabled, true);

    // With the thread's message box shown, Update puts the request in it; Update all asks for every register that needs an update.
    const written: [string, boolean][] = [];
    const stop = provideThreadWriter(place.threadId, (text, openPicker) => written.push([text, openPicker]));
    await render();
    await click("Update");
    await click("Update all");
    const line = desk.work(place).front[0]!;
    const asked = updateRequest(cascades(), [], [line]).text;
    assert.deepEqual(written, [
      [asked, true],
      [asked, true],
    ]);
    // With a choice open there, one button asks for that and for what is out of date and not covered, and leaves the choice of agent closed for the spec owner to make the choice first.
    const withChoice = cascades();
    const withNote = { ...line, state: FrontState.NeedsAddressing, notes: [{ id: "n1", agentId: "a", answered: false }] };
    Object.assign(withChoice.view.cascades[0]!, { front: [withNote], notes: [{ id: "n1", messageId: "a1", body: { kind: "choice", unitId: d, itemId: d, choice: "the order" } }] });
    await act(async () => root.render(React.createElement(cascadesContext.Provider, { value: withChoice }, React.createElement(CascadeFront, { threadId: place.threadId, locked: false, goneThrough: false, collapse: () => {} }))));
    assert.deepEqual(groups(), ["Needs addressing"]);
    assert.equal(button("Update"), null);
    await click("Address and update");
    assert.deepEqual(written.at(-1), [updateRequest(withChoice, withChoice.view.cascades[0]!.notes, [withNote]).text, false]);
    stop();

    // Once an agent says it is done, Needs is ready for review: its Review opens the thread's own Review panel on it.
    const writer = { kind: "agent" as const, agentId: "writer" };
    content.answerThreads([{ threadId: place.threadId, text: "Done." }], writer);
    const messageId = content.threads.find(({ id }) => id === place.threadId)!.messages.at(-1)!.id;
    desk.noteWork(place, writer, messageId, [], { notes: [], withdrawn: [], reviewAnswer: null, done: [{ scopeId, register: "needs" }] });
    await render();
    assert.deepEqual(groups(), ["Ready for review"]);
    assert.equal(button("Update"), null);
    await click("Review");
    assert.deepEqual(reviewed, [[place, { scopeId, register: "needs" }]]);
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
    // Text with a choice still to fill in leaves the choice of agent closed.
    await act(async () => void writeInThread("t2", "My choice:", false));
    assert.deepEqual(sent, ["opened", "opened"]);
    assert.match(container.textContent ?? "", /And these\.[\s\S]*My choice:/);
    await act(async () => root.unmount());
    assert.equal(canWriteInThread("t2"), false);
  });
});
