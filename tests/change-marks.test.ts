import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { markedDiff, rehypeChangeMarks } from "../modules/workflow/ui/changeMarks";

interface Node {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

/** A line of marked text as Markdown gives it: plain text, and each link `[text](address)` as an `a` element holding its text. */
function paragraphOf(marked: string): Node {
  const children = marked
    .split(/(\[[^\]]*\]\([^)]*\))/)
    .filter((part) => part.length > 0)
    .map((part): Node => {
      const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(part);
      return link == null ? { type: "text", value: part } : { type: "element", tagName: "a", properties: { href: link[2] }, children: [{ type: "text", value: link[1]! }] };
    });
  return { type: "root", children: [{ type: "element", tagName: "p", properties: {}, children }] };
}

/** The tag of the element holding the link to `href`, after the change marks are applied. */
function holderOfLink(tree: Node, href: string, parent: Node | null = null): string | null {
  if (tree.tagName === "a" && tree.properties?.href === href) return parent?.tagName ?? null;
  for (const child of tree.children ?? []) {
    const found = holderOfLink(child, href, tree);
    if (found != null) return found;
  }
  return null;
}

function marked(before: string, after: string): Node {
  const tree = paragraphOf(markedDiff(before, after));
  rehypeChangeMarks()(tree as Parameters<ReturnType<typeof rehypeChangeMarks>>[0]);
  return tree;
}

describe("change marks", () => {
  it("marks a mention a change adds as added, whole", () => {
    assert.equal(holderOfLink(marked("each holds", "each [THG-03](item:fact) holds"), "item:fact"), "ins");
  });

  it("marks a mention a change removes as removed, whole", () => {
    assert.equal(holderOfLink(marked("each [THG-03](item:fact) holds", "each holds"), "item:fact"), "del");
  });

  it("leaves a mention both versions keep unmarked", () => {
    assert.equal(holderOfLink(marked("each [THG-03](item:fact) holds", "each [THG-03](item:fact) holds firmly"), "item:fact"), "p");
  });
});
