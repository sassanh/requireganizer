"use client";

import { AccountTree, Close } from "@mui/icons-material";
import { Box, Button, Dialog, DialogContent, DialogTitle, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type KeyboardEvent, useContext, useRef, useState } from "react";

import { unitOpenerContext, useWorkflowView } from "workflow/ui";

import { CHARACTER_WIDTH, diagramOf, layOut, LINE_HEIGHT, PADDING, type PlacedNode } from "../diagram";
import { KIND_OF_LINK, MODEL, THING } from "../identifiers";
import { ModelReading } from "../model";
import { modelLevelOf } from "../registers";

const FONT = { fontFamily: "monospace", fontSize: 12 } as const;

/** One line of a box's text, drawn to exactly the width the layout gave it, so it never runs past its box. */
function Line({ text, x, y, bold = false }: { text: string; x: number; y: number; bold?: boolean }) {
  return (
    <text x={x} y={y} textLength={text.length * CHARACTER_WIDTH} lengthAdjust="spacingAndGlyphs" style={{ ...FONT, fontWeight: bold ? 700 : 400 }} fill="currentColor">
      {text}
    </text>
  );
}

/** The box beside `from` in a direction, by the grid the layout placed the boxes on; null at an edge of the grid. */
function neighbour(nodes: readonly PlacedNode[], from: PlacedNode, key: string): PlacedNode | null {
  const distance = (node: PlacedNode) => Math.abs(node.row - from.row) + Math.abs(node.column - from.column);
  const candidates = nodes.filter((node) => {
    switch (key) {
      case "ArrowRight":
        return node.row === from.row && node.column > from.column;
      case "ArrowLeft":
        return node.row === from.row && node.column < from.column;
      case "ArrowDown":
        return node.row > from.row;
      case "ArrowUp":
        return node.row < from.row;
      default:
        return false;
    }
  });
  return candidates.sort((left, right) => distance(left) - distance(right) || Math.abs(left.column - from.column) - Math.abs(right.column - from.column))[0] ?? null;
}

/**
 * The diagram of the model the register holds: at the product level the whole
 * product's model, in a module the module's own model and the product-wide
 * things it relates to or makes kinds of. Each box is reached with Tab or
 * the arrow keys and opened with Enter or a click.
 */
const DiagramView = observer(function DiagramView({ onOpened }: { onOpened: () => void }) {
  const { module, workflow } = useWorkflowView();
  const openUnit = useContext(unitOpenerContext);
  const level = modelLevelOf(workflow);
  const boxes = useRef(new Map<string, SVGGElement>());
  if (level == null) return null;
  const layout = layOut(diagramOf(new ModelReading(module.reader, level)));
  if (layout.nodes.length === 0) return <Typography color="text.secondary">The model holds no thing yet.</Typography>;
  const open = (id: string) => {
    const named = module.namedItem(id);
    if (named == null || openUnit == null) return;
    onOpened();
    openUnit({ module: named.module?.id ?? null, register: MODEL, unitId: id }, null);
  };
  const onKeyDown = (event: KeyboardEvent<SVGGElement>, node: PlacedNode) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open(node.id);
      return;
    }
    const next = neighbour(layout.nodes, node, event.key);
    if (next == null) return;
    event.preventDefault();
    boxes.current.get(next.id)?.focus();
  };
  return (
    <Box sx={{ overflow: "auto", color: "text.primary" }}>
      <svg width={layout.width} height={layout.height} role="group" aria-label="Model diagram">
        <defs>
          <marker id="kind-of" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M 1 1 L 11 6 L 1 11 z" fill="var(--mui-palette-background-paper, white)" stroke="currentColor" />
          </marker>
        </defs>
        {layout.edges.map((edge) => (
          <polyline
            key={edge.id}
            points={edge.points.map(({ x, y }) => `${x},${y}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.6}
            strokeDasharray={edge.kind === KIND_OF_LINK ? undefined : "4 3"}
            markerEnd={edge.kind === KIND_OF_LINK ? "url(#kind-of)" : undefined}
          />
        ))}
        {layout.nodes.map((node) => (
          <g
            key={node.id}
            ref={(element) => {
              if (element == null) boxes.current.delete(node.id);
              else boxes.current.set(node.id, element);
            }}
            tabIndex={0}
            role="button"
            aria-label={[node.title, ...node.lines].join(", ")}
            style={{ cursor: "pointer", outlineOffset: 2 }}
            onClick={() => open(node.id)}
            onKeyDown={(event) => onKeyDown(event, node)}
          >
            <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={node.kind === THING ? 4 : 12} fill="none" stroke="currentColor" strokeWidth={node.kind === THING ? 1.5 : 1} />
            <Line text={node.title} x={node.x + PADDING} y={node.y + PADDING + LINE_HEIGHT - 4} bold />
            {node.lines.length > 0 && (
              <line x1={node.x} x2={node.x + node.width} y1={node.y + PADDING + LINE_HEIGHT + PADDING / 2} y2={node.y + PADDING + LINE_HEIGHT + PADDING / 2} stroke="currentColor" strokeOpacity={0.4} />
            )}
            {node.lines.map((line, index) => (
              <Line key={index} text={line} x={node.x + PADDING} y={node.y + 2 * PADDING + (index + 2) * LINE_HEIGHT - 4} />
            ))}
          </g>
        ))}
      </svg>
    </Box>
  );
});

/** The button under the model register's header that shows the model's diagram, by pointer or keyboard, and the diagram it shows. */
export default function ModelDiagramButton() {
  const { workflow } = useWorkflowView();
  const [open, setOpen] = useState(false);
  const level = modelLevelOf(workflow);
  if (level == null) return null;
  const title = level === "product" ? "The whole product's model" : "This module's model";
  return (
    <>
      <Tooltip title="Show the model as a diagram">
        <Button size="small" startIcon={<AccountTree />} sx={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>
          Diagram
        </Button>
      </Tooltip>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth={false}>
        <DialogTitle>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
            <Box sx={{ flexGrow: 1 }}>{title}</Box>
            <Tooltip title="Close (Esc)">
              <IconButton size="small" onClick={() => setOpen(false)}>
                <Close fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        </DialogTitle>
        <DialogContent>
          <DiagramView onOpened={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
