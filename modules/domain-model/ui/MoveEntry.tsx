"use client";

import { ChevronRight, DriveFileMove } from "@mui/icons-material";
import { ListItemIcon, ListItemText, Menu, MenuItem } from "@mui/material";
import { useState } from "react";

import { PRODUCT_LEVEL_ID } from "modules";
import { ScopeLevel, type WorkflowModule } from "workflow";
import { perform } from "workflow/ui";

import { MODEL } from "../identifiers";
import { ModelReading } from "../model";
import { movable, movingWith } from "../moves";

/** Where a unit's More menu offers to move it: none for a unit that cannot move. */
export interface MoveTarget {
  id: string;
  label: string;
}

/**
 * Where a thing or a set of words can move: from its module to the whole
 * product, or from the whole product into a module; none for any other unit,
 * a removed one or where no other place is open.
 */
export function moveTargets(module: WorkflowModule, unitId: string, modules: readonly { id: string; name: string }[]): MoveTarget[] {
  const located = module.locate(unitId);
  if (located == null || located.item.removed || !movable(located.item.kind) || module.reader.productLevel == null) return [];
  return module.reader.level === ScopeLevel.Module ? [{ id: PRODUCT_LEVEL_ID, label: "To the whole product" }] : modules.map(({ id, name }) => ({ id, label: `Into ${name}` }));
}

/**
 * In a thing's or a set of words' More menu: moving it with the entries that
 * move with it. One place to move to is one entry; several open a list of
 * their own beside the menu.
 */
export default function MoveEntry({ module, unitId, targets, close }: { module: WorkflowModule; unitId: string; targets: readonly MoveTarget[]; close: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const move = (scope: string) => {
    setAnchor(null);
    close();
    const ids = movingWith(new ModelReading(module.reader), unitId);
    void perform(() => module.moveItems(ids, { scope, register: MODEL }), "It could not be moved.");
  };
  if (targets.length === 1) {
    return (
      <MenuItem onClick={() => move(targets[0].id)}>
        <ListItemIcon><DriveFileMove fontSize="small" /></ListItemIcon>
        <ListItemText>Move {targets[0].label.charAt(0).toLowerCase()}{targets[0].label.slice(1)}</ListItemText>
      </MenuItem>
    );
  }
  return (
    <>
      <MenuItem aria-haspopup="menu" aria-expanded={anchor != null} onClick={(event) => setAnchor(event.currentTarget)}>
        <ListItemIcon><DriveFileMove fontSize="small" /></ListItemIcon>
        <ListItemText>Move</ListItemText>
        <ChevronRight fontSize="small" sx={{ ml: 1, color: "text.secondary" }} />
      </MenuItem>
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: "top", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "left" }}>
        {targets.map(({ id, label }) => (
          <MenuItem key={id} onClick={() => move(id)}>
            {label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
