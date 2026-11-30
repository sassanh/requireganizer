import { textValue } from "workflow";

import { KIND_OF_LINK, type Level, MODULE_MARK, RELATIONSHIP, THING } from "./identifiers";
import { chosenOne, type Entry, ModelReading, sidesOf } from "./model";

/** A box of the diagram: a thing with its facts, or a relationship with how many on each side. */
export interface DiagramNode {
  id: string;
  kind: typeof THING | typeof RELATIONSHIP;
  title: string;
  lines: readonly string[];
}

/** A line of the diagram: from a relationship to a thing it relates, or from a thing to the thing it is a kind of. */
export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  kind: typeof RELATIONSHIP | typeof KIND_OF_LINK;
}

/** A model as a diagram draws it, before it is laid out. */
export interface DiagramContent {
  nodes: readonly DiagramNode[];
  edges: readonly DiagramEdge[];
}

/** How many of a thing, as a relationship box reads it. */
function counted(count: string, thing: string): string {
  return count === "any number" ? `any number of ${thing}` : `${count} ${thing}`;
}

/**
 * The diagram of a model: at the product level, the product-wide things,
 * relationships and kind-of links; for a module, its own things,
 * relationships and kind-of links and the product-wide things they relate
 * to or are kinds of. Every entry of a module's own model carries its mark.
 */
export function diagramOf(model: ModelReading): DiagramContent {
  const own = (kind: string): Entry[] => model.entriesOf(kind).filter(({ place }) => place === model.level);
  const relationships = own(RELATIONSHIP);
  const links = own(KIND_OF_LINK);
  const spokenOf = new Set([
    ...relationships.flatMap((entry) => sidesOf(entry)),
    ...links.flatMap(({ content }) => [chosenOne(content, "kind"), chosenOne(content, "of")]),
  ]);
  const things = [...own(THING), ...model.entriesOf(THING).filter(({ id, place }) => place !== model.level && spokenOf.has(id))];
  const shown = new Set(things.map(({ id }) => id));
  const marked = (place: Level, name: string) => (place === "module" ? `${MODULE_MARK} ${name}` : name);
  const nodes: DiagramNode[] = [
    ...things.map((thing): DiagramNode => ({
      id: thing.id,
      kind: THING,
      title: marked(thing.place, model.nameOf(thing.id)),
      lines: model.factsOf(thing.id).map((fact) => `${marked(fact.place, textValue(fact.content.name))}: ${model.kindOfValueOf(fact)}`),
    })),
    ...relationships.map((relationship): DiagramNode => {
      const [first, second] = sidesOf(relationship).map((side) => (side == null ? "a removed thing" : model.nameOf(side)));
      return {
        id: relationship.id,
        kind: RELATIONSHIP,
        title: marked(relationship.place, model.nameOf(relationship.id)),
        lines: [
          `each ${second} → ${counted(textValue(relationship.content.firstCount), first!)}`,
          `each ${first} → ${counted(textValue(relationship.content.secondCount), second!)}`,
        ],
      };
    }),
  ];
  const edges: DiagramEdge[] = [
    ...relationships.flatMap((relationship) =>
      [...new Set(sidesOf(relationship))].flatMap((side): DiagramEdge[] => (side != null && shown.has(side) ? [{ id: `${relationship.id}:${side}`, from: relationship.id, to: side, kind: RELATIONSHIP }] : [])),
    ),
    ...links.flatMap((link): DiagramEdge[] => {
      const [kind, of] = [chosenOne(link.content, "kind"), chosenOne(link.content, "of")];
      return kind != null && of != null && shown.has(kind) && shown.has(of) ? [{ id: link.id, from: kind, to: of, kind: KIND_OF_LINK }] : [];
    }),
  ];
  return { nodes, edges };
}

/** The width of one character of the diagram's monospace text, at its size, which every text is drawn to. */
export const CHARACTER_WIDTH = 7.2;
export const LINE_HEIGHT = 16;
export const PADDING = 8;
/** The distance between two lines running side by side in a gap between boxes. */
const TRACK = 10;
/** The smallest gap between two rows or columns of boxes. */
const SMALLEST_GAP = 24;

export interface PlacedNode extends DiagramNode {
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
  column: number;
}

export interface RoutedEdge extends DiagramEdge {
  /** The corners of the line, from its start to its end. */
  points: readonly { x: number; y: number }[];
}

export interface DiagramLayout {
  nodes: readonly PlacedNode[];
  edges: readonly RoutedEdge[];
  width: number;
  height: number;
}

/** The nodes in the order the grid places them: each connected part together, each node near those it is joined to. */
function placingOrder(content: DiagramContent): DiagramNode[] {
  const neighbours = new Map(content.nodes.map(({ id }) => [id, [] as string[]]));
  for (const { from, to } of content.edges) {
    neighbours.get(from)?.push(to);
    neighbours.get(to)?.push(from);
  }
  const byId = new Map(content.nodes.map((node) => [node.id, node]));
  const placed = new Set<string>();
  const order: DiagramNode[] = [];
  for (const start of content.nodes) {
    if (placed.has(start.id)) continue;
    const queue = [start.id];
    placed.add(start.id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      order.push(byId.get(id)!);
      for (const next of neighbours.get(id) ?? []) {
        if (placed.has(next)) continue;
        placed.add(next);
        queue.push(next);
      }
    }
  }
  return order;
}

/**
 * The diagram laid out on a grid, each box in a cell of its own, so no
 * name overlaps another. Each line leaves its box downward into the gap
 * under the box's row, runs along gaps between rows and columns only, each
 * on a track of its own there, and enters its other box from the gap above
 * it, so no line crosses a box, and so no name.
 */
export function layOut(content: DiagramContent): DiagramLayout {
  const order = placingOrder(content);
  const columns = Math.max(1, Math.ceil(Math.sqrt(order.length)));
  const rows = Math.max(1, Math.ceil(order.length / columns));
  const sized = order.map((node, index) => ({
    ...node,
    row: Math.floor(index / columns),
    column: index % columns,
    width: Math.ceil(Math.max(node.title.length, ...node.lines.map((line) => line.length)) * CHARACTER_WIDTH) + 2 * PADDING,
    height: (1 + node.lines.length) * LINE_HEIGHT + 2 * PADDING + (node.lines.length > 0 ? PADDING : 0),
  }));
  const byId = new Map(sized.map((node) => [node.id, node]));
  const columnWidths = Array.from({ length: columns }, (_unused, column) => Math.max(0, ...sized.filter((node) => node.column === column).map(({ width }) => width)));
  const rowHeights = Array.from({ length: rows }, (_unused, row) => Math.max(0, ...sized.filter((node) => node.row === row).map(({ height }) => height)));

  // Gap h lies above row h, the last one under the last row; gap v left of column v, the last one right of the last column.
  const rowGapTracks = Array.from({ length: rows + 1 }, () => [] as string[]);
  const columnGapTracks = Array.from({ length: columns + 1 }, () => [] as string[]);
  type Sized = (typeof sized)[number];
  const routes = content.edges.flatMap((edge): { edge: DiagramEdge; from: Sized; to: Sized; below: number; above: number; gap: number | null }[] => {
    const [from, to] = [byId.get(edge.from), byId.get(edge.to)];
    if (from == null || to == null) return [];
    const below = from.row + 1;
    const above = to.row;
    rowGapTracks[below]!.push(edge.id);
    if (below === above) return [{ edge, from, to, below, above, gap: null }];
    rowGapTracks[above]!.push(edge.id);
    const gap = to.column < from.column ? from.column : from.column + 1;
    columnGapTracks[gap]!.push(edge.id);
    return [{ edge, from, to, below, above, gap }];
  });
  const gapSize = (tracks: readonly string[]) => Math.max(SMALLEST_GAP, (tracks.length + 1) * TRACK);
  const rowGaps = rowGapTracks.map(gapSize);
  const columnGaps = columnGapTracks.map(gapSize);
  const columnGapStart = (gap: number) => columnGaps.slice(0, gap).reduce((sum, size) => sum + size, 0) + columnWidths.slice(0, gap).reduce((sum, size) => sum + size, 0);
  const rowGapStart = (gap: number) => rowGaps.slice(0, gap).reduce((sum, size) => sum + size, 0) + rowHeights.slice(0, gap).reduce((sum, size) => sum + size, 0);

  const nodes: PlacedNode[] = sized.map((node) => ({ ...node, x: columnGapStart(node.column) + columnGaps[node.column]!, y: rowGapStart(node.row) + rowGaps[node.row]! }));
  const placedById = new Map(nodes.map((node) => [node.id, node]));
  const ports = (node: PlacedNode, edges: readonly string[], edge: string) => node.x + (node.width * (edges.indexOf(edge) + 1)) / (edges.length + 1);
  const leaving = new Map(nodes.map(({ id }) => [id, routes.filter(({ from }) => from.id === id).map(({ edge }) => edge.id)]));
  const entering = new Map(nodes.map(({ id }) => [id, routes.filter(({ to }) => to.id === id).map(({ edge }) => edge.id)]));

  const edges: RoutedEdge[] = routes.map(({ edge, from, to, below, above, gap }) => {
    const start = placedById.get(from.id)!;
    const end = placedById.get(to.id)!;
    const startX = ports(start, leaving.get(start.id)!, edge.id);
    const endX = ports(end, entering.get(end.id)!, edge.id);
    const rowTrack = (gapIndex: number) => rowGapStart(gapIndex) + (rowGapTracks[gapIndex]!.indexOf(edge.id) + 1) * TRACK;
    const firstY = rowTrack(below);
    if (gap == null) {
      return { ...edge, points: [{ x: startX, y: start.y + start.height }, { x: startX, y: firstY }, { x: endX, y: firstY }, { x: endX, y: end.y }] };
    }
    const gapX = columnGapStart(gap) + (columnGapTracks[gap]!.indexOf(edge.id) + 1) * TRACK;
    const lastY = rowTrack(above);
    return {
      ...edge,
      points: [
        { x: startX, y: start.y + start.height },
        { x: startX, y: firstY },
        { x: gapX, y: firstY },
        { x: gapX, y: lastY },
        { x: endX, y: lastY },
        { x: endX, y: end.y },
      ],
    };
  });
  return { nodes, edges, width: columnGapStart(columns) + columnGaps[columns]!, height: rowGapStart(rows) + rowGaps[rows]! };
}
