import type { FocusPlace, StateDifference } from "history";
import { WORKFLOW } from "store";
import type { PreviewMarks, RemovedUnitMark, ThreadMark, UnitMark } from "workflow/ui";
export { shownWithRemoved } from "workflow/ui";

/** Where a register's threads on units neither state holds come among its marks: after all its units. */
const THREAD_POSITION = 1_000_000;

/** A thread mark's place among its register's marks, given its place among the register's marked threads. */
export function threadMarkPosition(index: number): number {
  return THREAD_POSITION + index;
}

/** What a preview marks in one of its modules, from how its state differs from the project now. */
export function previewMarksOf(difference: StateDifference, moduleId: string): PreviewMarks {
  const units = difference.units.filter((unit) => unit.moduleId === moduleId);
  const marks = new Map<string, UnitMark>();
  const removed = new Map<string, RemovedUnitMark[]>();
  const threads = new Map<string, (ThreadMark & { threadId: string })[]>();
  const counts = new Map<string, number>();
  for (const thread of difference.threads.filter((entry) => entry.moduleId === moduleId)) {
    counts.set(thread.register, (counts.get(thread.register) ?? 0) + 1);
    threads.set(thread.register, [
      ...(threads.get(thread.register) ?? []),
      {
        threadId: thread.threadId,
        unitId: thread.unitId,
        label: thread.label,
        text: thread.text,
        messagesAdded: thread.messagesAdded,
        messagesRemoved: thread.messagesRemoved,
        resolutionDiffers: thread.resolutionDiffers,
        onlyNow: thread.onlyNow,
      },
    ]);
  }
  for (const unit of units) {
    counts.set(unit.register, (counts.get(unit.register) ?? 0) + 1);
    switch (unit.change) {
      case "add":
        marks.set(unit.unitId, { change: "add" });
        break;
      case "change":
        marks.set(unit.unitId, {
          change: "change",
          content: unit.content,
          signature: unit.signature,
          threads: unit.threads,
          place: unit.place,
          versionNow: unit.versionNow,
        });
        break;
      case "remove":
        removed.set(unit.register, [
          ...(removed.get(unit.register) ?? []),
          { unitId: unit.unitId, unitKind: unit.unitKind, itemKind: unit.itemKind, label: unit.label, textNow: unit.textNow, after: unit.after },
        ]);
        break;
    }
  }
  return {
    of: (unitId) => marks.get(unitId) ?? null,
    removed: (register) => removed.get(register) ?? [],
    threads: (register) => threads.get(register) ?? [],
    count: (register) => counts.get(register) ?? 0,
  };
}

/** Orders keys compared part by part, the first part first. */
function compare(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return 0;
}

/** A place a preview marks: a unit, or a thread on a unit neither state holds, by the unit it was on. */
interface MarkedPlace {
  moduleId: string;
  register: string;
  unitId: string;
  position: number;
}

/**
 * The mark of a preview after or before the place with the focus, across
 * registers and modules, wrapping around; null when nothing is marked.
 * `rankOf` gives a module's place in the order the modules show, and
 * `positionOf` the place's position among its register's marks as the preview
 * shows them. Marks are taken register by register from the focus on, and a
 * mark's position is read only in the registers reached.
 */
export function adjacentMark(
  difference: StateDifference,
  focus: FocusPlace | null,
  direction: 1 | -1,
  rankOf: (moduleId: string) => number,
  positionOf: (place: FocusPlace) => number,
): MarkedPlace | null {
  const keyOf = (moduleId: string, register: string) => [rankOf(moduleId), WORKFLOW.registerIds.indexOf(register)];
  // Each register's marks, its units and then its threads on removed units, the registers in the order the page shows them, or the reverse.
  const registers = new Map<string, { key: number[]; places: FocusPlace[] }>();
  for (const { moduleId, register, unitId } of [...difference.units, ...difference.threads]) {
    const name = `${moduleId} ${register}`;
    let entry = registers.get(name);
    if (entry == null) registers.set(name, (entry = { key: keyOf(moduleId, register), places: [] }));
    entry.places.push({ moduleId, register, unitId });
  }
  const ordered = [...registers.values()].sort((left, right) => compare(left.key, right.key) * direction);
  if (ordered.length === 0) return null;
  /** A register's marks with their positions, in the direction moved. */
  const positioned = (places: readonly FocusPlace[]): MarkedPlace[] =>
    places
      .map((place) => ({ ...place, unitId: place.unitId!, position: positionOf(place) }))
      .sort((left, right) => (left.position - right.position) * direction);
  if (focus != null) {
    const focusKey = keyOf(focus.moduleId, focus.register);
    const focusPosition = focus.unitId == null ? -1 : positionOf(focus);
    for (const { key, places } of ordered) {
      const order = compare(key, focusKey) * direction;
      if (order < 0) continue;
      const marks = positioned(places);
      const next = order > 0 ? marks[0] : marks.find((mark) => (mark.position - focusPosition) * direction > 0);
      if (next != null) return next;
    }
  }
  return positioned(ordered[0]!.places)[0]!;
}
