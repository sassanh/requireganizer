import type { FocusPlace } from "history";
import { coverageUnitId, impactUnitId } from "workflow";

/** A unit an agent points the spec owner to. */
export type PointedPlace = FocusPlace & { unitId: string };

/**
 * The unit a finding or a choice is on: an item of any module, by its id,
 * or its coverage or impact in a stage; with what the unit was when the
 * note was given, its revision for an item and what a signature on it
 * covered for a coverage or an impact.
 */
export interface NotedUnit {
  itemId: string;
  unit?: { kind: "coverage" | "impact"; stage: string };
  revision: string;
  /** The agent that gave the note had taken part in the unit when it gave it. */
  ownWork?: true;
}

/** What an agent's reply finds wrong with a unit: the unit, a published rule that applies to it that it breaks, and how. */
export interface Finding extends NotedUnit {
  rule: string;
  how: string;
}

/** What an agent's reply names on a unit it leaves out of its proposal: the choice the unit makes that the items it rests on leave open. */
export interface Choice extends NotedUnit {
  choice: string;
}

/** A unit a Review answer could propose: the unit and what a signature on it covered when the agent reviewed it. */
export interface ProposedUnit {
  unitId: string;
  covers: string;
  /** The agent that reviewed it had taken part in it then. */
  ownWork?: true;
}

/** The workflow's id of the unit a note is on. */
export function notedUnitId(noted: Pick<NotedUnit, "itemId" | "unit">): string {
  return noted.unit == null ? noted.itemId : noted.unit.kind === "coverage" ? coverageUnitId(noted.unit.stage, noted.itemId) : impactUnitId(noted.unit.stage, noted.itemId);
}
