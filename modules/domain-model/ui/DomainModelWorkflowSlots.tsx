"use client";

import { type ReactNode, useMemo } from "react";

import { useProject } from "projectContext";
import { useWorkflowSlots, type WorkflowSlots, workflowSlotsContext } from "workflow/ui";

import { MODEL } from "../identifiers";
import ModelDiagramButton from "./ModelDiagram";
import MoveEntry, { moveTargets } from "./MoveEntry";
import ThingHoldings from "./ThingHoldings";

/**
 * Domain model's parts of the workflow's register and unit views, after those
 * the slots already hold: the diagram under the model register's header, moving
 * a thing or a set of words in its More menu, and on each thing all it holds.
 */
export default function DomainModelWorkflowSlots({ children }: { children: ReactNode }) {
  const outer = useWorkflowSlots();
  const { modules } = useProject();
  const slots = useMemo<WorkflowSlots>(
    () => ({
      ...outer,
      register: (props) => (
        <>
          {outer.register?.(props)}
          {props.register === MODEL && <ModelDiagramButton />}
        </>
      ),
      unitMenu: (props) => {
        const entries = outer.unitMenu?.(props) ?? [];
        const targets = props.preview ? [] : moveTargets(props.module, props.unitId, modules);
        return targets.length === 0 ? entries : [...entries, <MoveEntry key="move" module={props.module} unitId={props.unitId} targets={targets} close={props.close} />];
      },
      unitNotes: (props) => (
        <>
          {outer.unitNotes?.(props)}
          <ThingHoldings unitId={props.unitId} />
        </>
      ),
    }),
    [outer, modules],
  );
  return <workflowSlotsContext.Provider value={slots}>{children}</workflowSlotsContext.Provider>;
}
