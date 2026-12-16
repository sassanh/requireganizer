import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { indexTemplates, parseTemplateChanges, templateChanges, withTemplateChanges } from "../cloudflare/indexTemplates";
import type { Template } from "../modules/agents";

const template = (id: string, model = "m"): Template => ({ id, name: id, endpoint: "https://example.com/v1", key: `key-${id}`, model });

/** An account's index and its projects' objects, each object sending what a save changed, as the objects send it. */
function account(held: readonly Template[]) {
  let index: Template[] = [...held];
  const project = (read: readonly Template[] = index) =>
    indexTemplates(read, (changes) => {
      index = withTemplateChanges(index, changes);
    });
  return { project, index: () => index };
}

describe("templates a project's object saves to its index", () => {
  it("keeps a template another project added since this one read the list", () => {
    const { project, index } = account([template("t1")]);
    const first = project();
    const second = project();
    first.save([...first.read(), template("t2")]);
    second.save(second.read().map((kept) => (kept.id === "t1" ? template("t1", "changed") : kept)));
    assert.deepEqual(index(), [template("t1", "changed"), template("t2")]);
  });

  it("keeps every template when the object could not read the list as it started", () => {
    const { project, index } = account([template("t1"), template("t2")]);
    const unread = project([]);
    unread.save([template("t3")]);
    assert.deepEqual(index(), [template("t1"), template("t2"), template("t3")]);
  });

  it("removes only the template the save removed", () => {
    const { project, index } = account([template("t1"), template("t2")]);
    const first = project();
    const second = project();
    first.save([...first.read(), template("t3")]);
    second.save(second.read().filter(({ id }) => id !== "t1"));
    assert.deepEqual(index(), [template("t2"), template("t3")]);
  });

  it("sends nothing for a save that changes nothing", () => {
    let sent = 0;
    const templates = indexTemplates([template("t1")], () => {
      sent += 1;
    });
    templates.save([template("t1")]);
    assert.equal(sent, 0);
  });

  it("finds what changed and reads it back from a request", () => {
    const changes = templateChanges([template("t1"), template("t2")], [template("t2", "new"), template("t3")]);
    assert.deepEqual(changes, { put: [template("t2", "new"), template("t3")], remove: ["t1"] });
    assert.deepEqual(parseTemplateChanges(JSON.parse(JSON.stringify(changes))), changes);
    assert.equal(parseTemplateChanges({ put: [{ id: "x" }], remove: [] }), null);
    assert.equal(parseTemplateChanges([template("t1")]), null);
  });
});
