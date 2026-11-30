"use client";

import { Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { Fragment } from "react";

import { ItemChip, useWorkflowView } from "workflow/ui";

import { THING } from "../identifiers";
import { type Held, ModelReading } from "../model";
import { modelLevelOf } from "../registers";

/** Held entries on one line after their label: each as its chip, those from a thing it is a kind of marked with that thing. */
function HeldLine({ label, held, thing }: { label: string; held: readonly Held[]; thing: string }) {
  if (held.length === 0) return null;
  return (
    <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap", alignItems: "center" }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      {held.map(({ entry, from }) => (
        <Fragment key={entry.id}>
          <ItemChip itemId={entry.id} />
          {from !== thing && (
            <>
              <Typography variant="caption" color="text.secondary">from</Typography>
              <ItemChip itemId={from} />
            </>
          )}
        </Fragment>
      ))}
    </Stack>
  );
}

/** Every fact and relationship a thing holds, its own and those it holds from each thing it is a kind of, directly or further up, each of those marked with the thing it comes from. */
const ThingHoldings = observer(function ThingHoldings({ unitId }: { unitId: string }) {
  const { module, workflow } = useWorkflowView();
  const level = modelLevelOf(workflow);
  if (level == null || module.locate(unitId)?.item.kind !== THING) return null;
  const model = new ModelReading(module.reader, level);
  return (
    <Stack spacing={0.5} sx={{ mt: 1 }}>
      <HeldLine label="Facts" held={model.heldFacts(unitId)} thing={unitId} />
      <HeldLine label="Relationships" held={model.heldRelationships(unitId)} thing={unitId} />
    </Stack>
  );
});

export default ThingHoldings;
