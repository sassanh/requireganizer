"use client";

import { type ReactNode, useMemo } from "react";

import { useWorkflowSlots, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import { MODEL } from "../identifiers";
import ModelDiagramButton from "./ModelDiagram";
import MoveEntry from "./MoveEntry";
import ThingHoldings from "./ThingHoldings";

/**
 * Domain model's parts of the workflow's register and unit views, after those
 * the slots already hold: the diagram under the model register's header, moving
 * a thing or a set of words beside its actions, and on each thing all it
 * holds.
 */
export default function DomainModelWorkflowSlots({ children }: { children: ReactNode }) {
  const outer = useWorkflowSlots();
  const slots = useMemo<WorkflowSlots>(
    () => ({
      ...outer,
      register: (props) => (
        <>
          {outer.register?.(props)}
          {props.register === MODEL && <ModelDiagramButton />}
        </>
      ),
      unit: (props) => (
        <>
          {outer.unit?.(props)}
          {!props.preview && <MoveEntry unitId={props.unitId} />}
        </>
      ),
      unitNotes: (props) => (
        <>
          {outer.unitNotes?.(props)}
          <ThingHoldings unitId={props.unitId} />
        </>
      ),
    }),
    [outer],
  );
  return <workflowSlotsContext.Provider value={slots}>{children}</workflowSlotsContext.Provider>;
}
