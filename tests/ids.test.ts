import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ID_LENGTH, newId } from "../shared/utilities";

describe("ids", () => {
  it("are 12 letters and digits, and do not repeat", () => {
    const ids = Array.from({ length: 10_000 }, newId);
    for (const id of ids) assert.match(id, new RegExp(`^[0-9A-Za-z]{${ID_LENGTH}}$`));
    assert.equal(new Set(ids).size, ids.length);
  });
});
