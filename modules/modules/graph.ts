import { type EdgeLabel, Graph, type GraphLabel, layout, type NodeLabel } from "@dagrejs/dagre";

/** A module's card as the graph places it: its size, and the modules it depends on, by id. */
export interface GraphCard {
  id: string;
  width: number;
  height: number;
  dependsOn: readonly string[];
}

export interface GraphPoint {
  x: number;
  y: number;
}

/** The arrow of a dependency: from the card of the module that depends on another, `from`, to that one's, `to`, through its points. */
export interface GraphArrow {
  from: string;
  to: string;
  points: readonly GraphPoint[];
}

/** Where the cards and the arrows of a graph are, from its top left corner. */
export interface GraphLayout {
  width: number;
  height: number;
  /** Row by row from the top, each row from the left. */
  cards: readonly { id: string; left: number; top: number }[];
  arrows: readonly GraphArrow[];
}

/** The space between two cards of a row, that beside an arrow passing through a row, and that between two rows, where the arrows cross. */
const CARD_SPACE = 32;
const ARROW_SPACE = 24;
const ROW_SPACE = 80;

/** The space around the graph, in which a card's focus ring shows. */
const MARGIN = 4;

/** How far a row's top may be from a point that is on it, as both are worked out in fractions. */
const TOLERANCE = 0.5;

/**
 * Lay out cards in rows, those that depend on no card given in the top row
 * and each other card in the row below the lowest it depends on, with an
 * arrow up to each card it depends on. The cards of a row are level at their
 * top. The arrows that leave a card, and those that reach it, are spread
 * evenly along its edge. An arrow crosses from one row to the next only
 * between them, and goes straight up through a row on its way, so it passes
 * over no card.
 */
export function layoutGraph(cards: readonly GraphCard[]): GraphLayout {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>();
  // The library aligns a row before it turns the graph bottom to top, so "bottom" here is the top of the row.
  graph.setGraph({ rankdir: "BT", rankalign: "bottom", ranker: "longest-path", nodesep: CARD_SPACE, edgesep: ARROW_SPACE, ranksep: ROW_SPACE, marginy: MARGIN });
  for (const { id, width, height } of cards) graph.setNode(id, { width, height });
  for (const { id, dependsOn } of cards) for (const on of dependsOn) if (graph.hasNode(on)) graph.setEdge(id, on, {});
  layout(graph);

  const nodes = cards.map(({ id, width, height }) => ({ id, width, height, ...(graph.node(id) as Required<Pick<NodeLabel, "x" | "y" | "rank">>) }));
  // The library's width counts only the cards, though an arrow may pass beside them all.
  const sides = [...nodes.flatMap(({ x, width }) => [x - width / 2, x + width / 2]), ...graph.edges().flatMap((edge) => graph.edge(edge).points!.map(({ x }) => x))];
  const shift = MARGIN - Math.min(...sides);

  const placed = new Map(nodes.map(({ id, rank, width, height, x, y }) => [id, { id, rank, width, left: x + shift - width / 2, top: y - height / 2, bottom: y + height / 2 }]));
  const rows = new Map<number, { top: number; bottom: number }>();
  for (const { rank, top, bottom } of placed.values()) rows.set(rank, { top, bottom: Math.max(bottom, rows.get(rank)?.bottom ?? bottom) });

  // The library's points start and end on the two cards, with one at the top of each row passed and one between every two rows.
  const routes = graph.edges().map(({ v: from, w: to }) => ({
    from,
    to,
    way: graph
      .edge(from, to)
      .points!.slice(1, -1)
      .map(({ x, y }) => ({ x: x + shift, y })),
  }));
  type Route = (typeof routes)[number];
  /** Where along the edge of the card `id` one of the arrows that meet it there does so: they keep the order they have on their way, at `heading`. */
  const meeting = (id: string, meet: readonly Route[], route: Route, heading: (route: Route) => GraphPoint): number => {
    const { left, width } = placed.get(id)!;
    const before = meet.filter((other) => heading(other).x < heading(route).x).length;
    return left + (width * (before + 1)) / (meet.length + 1);
  };
  const arrows = routes.map((route): GraphArrow => {
    const { from, to, way } = route;
    const startX = meeting(from, routes.filter((other) => other.from === from), route, (other) => other.way[0]!);
    const endX = meeting(to, routes.filter((other) => other.to === to), route, (other) => other.way.at(-1)!);
    const end = placed.get(to)!;
    return {
      from,
      to,
      points: [
        { x: startX, y: placed.get(from)!.top },
        // Between two rows an arrow crosses in one curve, without the library's point there.
        ...way.flatMap(({ x, y }) => {
          const row = [...rows.values()].find(({ top }) => Math.abs(top - y) < TOLERANCE);
          return row == null ? [] : [{ x, y: row.bottom }, { x, y: row.top }];
        }),
        { x: endX, y: rows.get(end.rank)!.bottom },
        { x: endX, y: end.bottom },
      ],
    };
  });

  return {
    width: Math.max(...sides) + shift + MARGIN,
    height: graph.graph().height!,
    cards: [...placed.values()].sort((one, other) => other.rank - one.rank || one.left - other.left).map(({ id, left, top }) => ({ id, left, top })),
    arrows,
  };
}

/** The line through an arrow's points as an SVG path, leaving and reaching each one vertically. */
export function arrowPath(points: readonly GraphPoint[]): string {
  return points
    .map(({ x, y }, index) => {
      const before = points[index - 1];
      if (before == null) return `M ${x} ${y}`;
      const middle = (before.y + y) / 2;
      return `C ${before.x} ${middle}, ${x} ${middle}, ${x} ${y}`;
    })
    .join(" ");
}
