"use client";

import { DriveFileMove } from "@mui/icons-material";
import { Button, Menu, MenuItem, Tooltip } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { PRODUCT_LEVEL_ID } from "modules";
import { useProject } from "projectContext";
import { perform, useWorkflowView } from "workflow/ui";

import { MODEL } from "../identifiers";
import { ModelReading } from "../model";
import { movable, movingWith } from "../moves";
import { modelLevelOf } from "../registers";

/**
 * Beside a thing's or a set of words' actions: moving it from its module to
 * the whole product, or from the whole product into a module, with the
 * entries that move with it.
 */
const MoveEntry = observer(function MoveEntry({ unitId }: { unitId: string }) {
  const { module, workflow } = useWorkflowView();
  const { modules } = useProject();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const level = modelLevelOf(workflow);
  const located = module.locate(unitId);
  if (level == null || located == null || located.item.removal != null || !movable(located.item.kind)) return null;
  const targets = level === "module" ? [{ id: PRODUCT_LEVEL_ID, label: "To the whole product" }] : modules.map(({ id, name }) => ({ id, label: `Into ${name}` }));
  if (targets.length === 0 || (level === "module" && !module.linkedModules.some(({ level: linked }) => linked === "product"))) return null;
  const move = (owner: string) => {
    setAnchor(null);
    const ids = movingWith(new ModelReading(module.reader, level), unitId);
    void perform(() => module.moveItems(ids, { owner, register: MODEL }), "It could not be moved.");
  };
  return (
    <>
      <Tooltip title="Move it between this module and the whole product">
        <Button size="small" startIcon={<DriveFileMove />} onClick={(event) => setAnchor(event.currentTarget)}>
          Move
        </Button>
      </Tooltip>
      <Menu anchorEl={anchor} open={anchor != null} onClose={() => setAnchor(null)}>
        {targets.map(({ id, label }) => (
          <MenuItem key={id} onClick={() => move(id)}>
            {label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
});

export default MoveEntry;
