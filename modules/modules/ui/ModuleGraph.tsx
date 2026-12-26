"use client";

import { Box } from "@mui/material";
import { comparer } from "mobx";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ModuleSummary } from "modules";

import { arrowPath, type GraphArrow, layoutGraph } from "../graph";

/** How wide a module's card is in the graph, and at least in a grid. */
export const CARD_WIDTH = 260;

/** An arrow's head: how far it reaches back from its tip, and to either side. */
const HEAD_LENGTH = 9;
const HEAD_SIDE = 5;

/** The arrow of one dependency, in the theme's main color while `highlighted`, and faint while `faded`. */
function Arrow({ arrow, highlighted, faded }: { arrow: GraphArrow; highlighted: boolean; faded: boolean }) {
  const tip = arrow.points.at(-1)!;
  /** 1 for an arrow pointing down, -1 for one pointing up. */
  const direction = Math.sign(tip.y - arrow.points[0]!.y);
  const base = tip.y - direction * HEAD_LENGTH;
  // The line ends where the head starts.
  const line = [...arrow.points.filter(({ y }) => (base - y) * direction > 0), { x: tip.x, y: base }];
  return (
    <Box component="g" sx={{ color: highlighted ? "primary.main" : "text.secondary", opacity: faded ? 0.2 : 1, transition: "opacity 120ms" }}>
      <path d={arrowPath(line)} fill="none" stroke="currentColor" strokeWidth={highlighted ? 2.5 : 1.5} />
      <path d={`M ${tip.x - HEAD_SIDE} ${base} L ${tip.x} ${tip.y} L ${tip.x + HEAD_SIDE} ${base} Z`} fill="currentColor" />
    </Box>
  );
}

/**
 * Modules as cards in rows, each below the modules it depends on, with an
 * arrow up to each of those. The card pointed at, or else the one with
 * the focus, has its arrows highlighted and the others faded. A graph wider
 * than the page scrolls sideways by itself.
 */
export default function ModuleGraph({
  modules,
  dependsOn,
  card,
}: {
  modules: readonly ModuleSummary[];
  /** The modules each one depends on, by id. */
  dependsOn: ReadonlyMap<string, readonly string[]>;
  /** A module's card, given the names of the modules it depends on. */
  card: (module: ModuleSummary, dependsOn: readonly string[]) => ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  /** The height of each card, by module; none until they are measured, before the page first shows them. */
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const graph = useMemo(
    () => layoutGraph(modules.map(({ id }) => ({ id, width: CARD_WIDTH, height: heights.get(id) ?? 0, dependsOn: dependsOn.get(id) ?? [] }))),
    [modules, dependsOn, heights],
  );
  const ids = modules.map(({ id }) => id).join();
  useLayoutEffect(() => {
    const cards = Array.from(area.current?.querySelectorAll<HTMLElement>("[data-graph-card]") ?? []);
    const measure = () => {
      const measured = new Map(cards.map((each) => [each.dataset.graphCard!, each.offsetHeight]));
      setHeights((before) => (comparer.structural(before, measured) ? before : measured));
    };
    measure();
    const observer = new ResizeObserver(measure);
    cards.forEach((each) => observer.observe(each));
    return () => observer.disconnect();
  }, [ids]);
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const byId = new Map(modules.map((module) => [module.id, module]));
  // A card that went while pointed at or focused, such as an archived module's, marks nothing.
  const marked = [pointed, focused].find((id) => id != null && byId.has(id)) ?? null;
  return (
    <Box sx={{ overflowX: "auto", flexShrink: 0 }}>
      <Box ref={area} sx={{ position: "relative", mx: "auto" }} style={{ width: graph.width, height: graph.height }}>
        <Box component="svg" aria-hidden="true" width={graph.width} height={graph.height} sx={{ position: "absolute", top: 0, left: 0, pointerEvents: "none" }}>
          {graph.arrows.map((arrow) => {
            const highlighted = marked === arrow.from || marked === arrow.to;
            return <Arrow key={`${arrow.from} ${arrow.to}`} arrow={arrow} highlighted={highlighted} faded={marked != null && !highlighted} />;
          })}
        </Box>
        {graph.cards.map(({ id, left, top }) => (
          <Box
            key={id}
            data-graph-card={id}
            style={{ left, top }}
            sx={{ position: "absolute", width: CARD_WIDTH }}
            onPointerEnter={() => setPointed(id)}
            onPointerLeave={() => setPointed(null)}
            onFocus={() => setFocused(id)}
            onBlur={() => setFocused(null)}
          >
            {card(byId.get(id)!, (dependsOn.get(id) ?? []).flatMap((on) => byId.get(on)?.name ?? []))}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
