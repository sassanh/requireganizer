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
    assert.deepEqual(writeRequest(cascades(), place, [line!]), {
      decide: false,
      text: [
        "Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there:",
        `- Needs: out of date: ${mentionMarkup(content.codeOf(d)!, d)}; not covered yet: ${mentionMarkup(content.codeOf(f)!, f)}`,
      ].join("\n"),
    });
    // An item with a finding or a choice open on it in the thread is named too, on its own register's line only.
    const page = cascades();
    page.view.cascades[0]!.notes = [
      { body: { kind: "finding", unitId: d, itemId: d, rule: "rule", how: "how" } },
      { body: { kind: "choice", unitId: d, itemId: d, choice: "choice" } },
      { body: { kind: "finding", unitId: b, itemId: b, rule: "rule", how: "how" } },
    ] as never;
    const named = mentionMarkup(content.codeOf(d)!, d);
    // A choice open there is named in its own words, with a line for the spec owner's choice, which the request waits on.
    const { text, decide } = writeRequest(page, place, [line!]);
    assert.equal(decide, true);
    const [ask, row, ...choice] = text.split("\n");
    assert.match(ask!, /there\. Follow my choice under each choice:$/);
    assert.ok(row!.endsWith(`; open findings on: ${named}`));
    assert.deepEqual(choice, [`  Choice on ${named}: choice`, "  My choice: "]);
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
    const { desk, scopeId, place, d, cascades, marked, reviewed } = frontAtNeeds();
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
    const written: [string, boolean][] = [];
    const stop = provideThreadWriter(place.threadId, (text, openPicker) => written.push([text, openPicker]));
    await render();
    await click("Write");
    await click("Write all");
    const line = desk.frontWork(place)[0]!;
    const asked = writeRequest(cascades(), place, [line]).text;
    assert.deepEqual(written, [
      [asked, true],
      [asked, true],
    ]);
    // With a choice open there, Write leaves the choice of agent closed for the spec owner to make the choice first.
    const withChoice = cascades();
    Object.assign(withChoice.view.cascades[0]!, { notes: [{ messageId: "a1", body: { kind: "choice", unitId: d, itemId: d, choice: "the order" } }] });
    await act(async () => root.render(React.createElement(cascadesContext.Provider, { value: withChoice }, React.createElement(CascadeFront, { threadId: place.threadId, locked: false, goneThrough: false }))));
    await click("Write");
    assert.deepEqual(written.at(-1), [writeRequest(withChoice, place, [line]).text, false]);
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
    // Text with a choice still to fill in leaves the choice of agent closed.
    await act(async () => void writeInThread("t2", "My choice:", false));
    assert.deepEqual(sent, ["opened", "opened"]);
    assert.match(container.textContent ?? "", /And these\.[\s\S]*My choice:/);
    await act(async () => root.unmount());
    assert.equal(canWriteInThread("t2"), false);
  });
});

describe("Address on a Review answer", () => {
  before(registerDomGlobals);
  after(() => document.body.replaceChildren());

  /** The page's reading of Cascades with `notes` open in the thread and messages a1 and a2 its Review answers. */
  const withNotes = (fixture: ReturnType<typeof frontAtNeeds>, notes: unknown[]) => {
    const page = fixture.cascades();
    Object.assign(page.view.cascades[0]!, { notes, reviewAnswers: ["a1", "a2"] });
    return page;
  };

  it("asks to address only that answer's open findings and choices, waiting on the spec owner's choice when it has one", async () => {
    const { addressRequest } = await import("../modules/cascades/ui/front");
    const fixture = frontAtNeeds();
    const { content, place, b, d } = fixture;
    const finding = (messageId: string, itemId: string) => ({ messageId, body: { kind: "finding", unitId: itemId, itemId, rule: "rule", how: "how" } });
    const choice = (messageId: string, itemId: string, words: string) => ({ messageId, body: { kind: "choice", unitId: itemId, itemId, choice: words } });
    const named = (itemId: string) => mentionMarkup(content.codeOf(itemId)!, itemId);

    // Only findings: the request names what they are on, and the agent can be chosen at once.
    const onlyFindings = withNotes(fixture, [finding("a1", d), finding("a2", b)]);
    assert.deepEqual(addressRequest(onlyFindings, place, "a1"), {
      decide: false,
      text: [
        "Please address what the Review answer found that is still open, updating what it is on or saying why it can stay as it is, and mark each register done once nothing more needs changing there:",
        `- Needs: findings on ${named(d)}`,
      ].join("\n"),
    });

    // With a choice, each is named in its own words with a line for the spec owner's choice; another answer's notes stay out.
    const withChoice = withNotes(fixture, [finding("a1", d), choice("a1", d, "the order of the stories"), choice("a2", b, "the name")]);
    assert.deepEqual(addressRequest(withChoice, place, "a1"), {
      decide: true,
      text: [
        "Please address what the Review answer found that is still open, updating what it is on or saying why it can stay as it is, and mark each register done once nothing more needs changing there. Follow my choice under each choice:",
        `- Needs: findings on ${named(d)}`,
        `  Choice on ${named(d)}: the order of the stories`,
        "  My choice: ",
      ].join("\n"),
    });

    // Once nothing it gave is open, there is nothing to address.
    assert.equal(addressRequest(withNotes(fixture, [finding("a2", b)]), place, "a1"), null);
  });

  it("writes the request in the message box, leaves the choice of agent closed with a choice, and goes once nothing is open", async () => {
    const React = await import("react");
    const { act } = await import("react");
    const { createThemedRoot } = await import("./support/themedRoot");
    const { cascadesContext } = await import("../modules/cascades/ui/context");
    const { MessageNote } = await import("../modules/cascades/ui/CascadesWorkflowSlots");
    const { provideThreadWriter } = await import("../modules/workflow/ui/threadWriting");
    const { addressRequest } = await import("../modules/cascades/ui/front");
    const fixture = frontAtNeeds();
    const { place, d } = fixture;
    const container = document.createElement("div");
    document.body.append(container);
    const root = await createThemedRoot(container);
    const render = async (page: CascadesPageValue) => act(async () => root.render(React.createElement(cascadesContext.Provider, { value: page }, React.createElement(MessageNote, { threadId: place.threadId, messageId: "a1" }))));
    const address = () => [...container.querySelectorAll("button")].find((each) => each.textContent === "Address") ?? null;
    const written: [string, boolean][] = [];
    const stop = provideThreadWriter(place.threadId, (text, openPicker) => written.push([text, openPicker]));

    const findingsOnly = withNotes(fixture, [{ messageId: "a1", body: { kind: "finding", unitId: d, itemId: d, rule: "rule", how: "how" } }]);
    await render(findingsOnly);
    await act(async () => address()!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const withChoice = withNotes(fixture, [{ messageId: "a1", body: { kind: "choice", unitId: d, itemId: d, choice: "the order" } }]);
    await render(withChoice);
    await act(async () => address()!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.deepEqual(written, [
      [addressRequest(findingsOnly, place, "a1")!.text, true],
      [addressRequest(withChoice, place, "a1")!.text, false],
    ]);

    // With no message box taking text, it is off.
    stop();
    await render(withChoice);
    assert.equal(address()?.disabled, true);

    // Once all it gave is withdrawn or dismissed, only the chip stays.
    await render(withNotes(fixture, []));
    assert.equal(address(), null);
    assert.match(container.textContent ?? "", /Review answer/);
    await act(async () => root.unmount());
  });
});
