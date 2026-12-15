import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { serializeCanonical, serializeCanonicalInSlices, serializeCompact } from "../modules/storage/canonicalJson";

/** The canonical text as it was written before it was written in runs: every piece in one list, joined once. */
function reference(value: unknown, indent = ""): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((entry) => `${inner}${reference(entry ?? null, inner)}`).join(",\n")}\n${indent}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (keys.length === 0) return "{}";
  return `{\n${keys.map((key) => `${inner}${JSON.stringify(key)}: ${reference(record[key], inner)}`).join(",\n")}\n${indent}}`;
}

/** A value whose text runs far past one run, with keys out of order, integer-like keys, empty lists and objects, and text to escape. */
function largeValue(): unknown {
  return {
    zeta: Array.from({ length: 3000 }, (_, index) => ({
      id: `item-${index}`,
      "10": index,
      "2": [index, null, true, "a\n\"b\"\u0000😀"],
      content: { title: ["Text ".repeat(index % 40)], empty: [], none: {}, skipped: undefined },
    })),
    alpha: "x".repeat(200_000),
    beta: [],
  };
}

describe("the canonical text", () => {
  it("is the same text it was, written in runs", () => {
    const value = largeValue();
    assert.equal(serializeCanonical(value), `${reference(value)}\n`);
    assert.equal(serializeCanonical(null), "null\n");
    assert.equal(serializeCanonical({}), "{}\n");
  });

  it("is the same text written in slices", async () => {
    const value = largeValue();
    assert.equal(await serializeCanonicalInSlices(value), serializeCanonical(value));
  });
});

describe("compact canonical JSON", () => {
  it("is the canonical value with no whitespace, keys in the same order", () => {
    const value = { b: [1, { "2": "x", a: null, z: "é\n" }], a: {}, c: [], "10": true, d: undefined };
    const compact = serializeCompact(value);
    assert.equal(compact, '{"10":true,"a":{},"b":[1,{"2":"x","a":null,"z":"é\\n"}],"c":[]}');
    assert.deepEqual(JSON.parse(compact), JSON.parse(serializeCanonical(value)));
    assert.equal(serializeCompact(null), "null");
    assert.equal(serializeCompact("a b"), '"a b"');
  });

  it("gives equal values equal bytes whatever order their keys came in", () => {
    assert.equal(serializeCompact({ a: 1, b: { c: 2, d: 3 } }), serializeCompact({ b: { d: 3, c: 2 }, a: 1 }));
  });
});
