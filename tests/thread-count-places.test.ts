import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { threadCountPlaces } from "../modules/delegation/threadCounts";
import { countText } from "../modules/delegation/ui/ThreadCount";

/** Units of the module "lending" by register: "u-dm" in the domain model, "u-req1" and "u-req2" in requirements, "u-tests" in tests. */
const registerOfUnit = (unitId: string) => ({ "u-dm": "domain-model", "u-req1": "requirements", "u-req2": "requirements", "u-tests": "tests" })[unitId] ?? null;

const placesIn = (scopeId: string, threads: { key: string; scopeId: string; register: string }[], holds: Record<string, { scopeId: string; threadId: string }>) =>
  Object.fromEntries(threadCountPlaces(scopeId, threads, holds, registerOfUnit));

describe("where a module counts its open threads", () => {
  it("counts a thread with work in one register of the module on that register", () => {
    assert.deepEqual(
      placesIn("lending", [{ key: "lending t1", scopeId: "lending", register: "requirements" }], { "u-req1": { scopeId: "lending", threadId: "t1" }, "u-req2": { scopeId: "lending", threadId: "t1" } }),
      { "lending t1": "requirements" },
    );
  });

  it("counts a thread with work in two registers of the module on the module's name", () => {
    assert.deepEqual(
      placesIn("lending", [{ key: "lending t1", scopeId: "lending", register: "requirements" }], { "u-tests": { scopeId: "lending", threadId: "t1" } }),
      { "lending t1": null },
    );
  });

  it("counts a thread of another place by the registers of the units it holds here, not its own register", () => {
    const thread = { key: "product-level p1", scopeId: "product-level", register: "requirements" };
    assert.deepEqual(placesIn("lending", [thread], { "u-dm": { scopeId: "product-level", threadId: "p1" } }), { "product-level p1": "domain-model" });
    assert.deepEqual(
      placesIn("lending", [thread], { "u-dm": { scopeId: "product-level", threadId: "p1" }, "u-tests": { scopeId: "product-level", threadId: "p1" } }),
      { "product-level p1": null },
    );
  });

  it("judges each module on its own: units held elsewhere do not count", () => {
    assert.deepEqual(
      placesIn("lending", [{ key: "lending t1", scopeId: "lending", register: "requirements" }], { "u-elsewhere": { scopeId: "lending", threadId: "t1" } }),
      { "lending t1": "requirements" },
    );
  });
});

describe("a thread badge's counts in full", () => {
  it("names only the halves that show", () => {
    assert.equal(countText(2, 4), "2 wait · 4 open");
    assert.equal(countText(0, 4), "4 open");
    assert.equal(countText(2, 2), "2 wait");
  });
});
